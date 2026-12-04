/**
 * Bounded, non-blocking event bus.
 *
 * The bus sits between the engine and host sinks:
 *
 * - Events are always appended to a bounded ring (so `drain()`/`recent()` can
 *   replay them to an async consumer), oldest-first eviction on overflow.
 * - Subscribers are called synchronously, in registration order.
 * - A throwing subscriber is contained: the error is reported through
 *   `onListenerError` and never propagates into the validation path, so one bad
 *   sink cannot drop frames for everyone else.
 *
 * @packageDocumentation
 */

import type { EventSink, StrictlyEvent } from "./types/events.js";

/** What to drop when the ring is full. */
export type OverflowPolicy = "drop-oldest" | "drop-new";

/** Options for {@link EventBus}. */
export interface EventBusOptions {
  /**
   * Ring capacity. Bounded so a slow/absent consumer cannot grow memory.
   * @default 1024
   */
  readonly capacity?: number;
  /** @default "drop-oldest" */
  readonly overflow?: OverflowPolicy;
  /** Initial subscriber. */
  readonly sink?: EventSink;
  /**
   * Called when a subscriber throws. The bus itself performs no I/O; hosts
   * typically log here. Must not throw.
   */
  readonly onListenerError?: (error: unknown, event: StrictlyEvent) => void;
}

/** Bounded ring + subscriber fan-out. */
export class EventBus {
  private readonly capacity: number;
  private readonly overflow: OverflowPolicy;
  private readonly onListenerError: ((error: unknown, event: StrictlyEvent) => void) | undefined;
  private readonly listeners = new Set<EventSink>();
  private readonly ring: (StrictlyEvent | undefined)[];
  /** Index of the oldest retained event. */
  private head = 0;
  private filled = 0;
  private droppedCount = 0;
  private emittedCount = 0;

  constructor(options: EventBusOptions = {}) {
    this.capacity = Math.max(1, options.capacity ?? 1024);
    this.overflow = options.overflow ?? "drop-oldest";
    this.onListenerError = options.onListenerError;
    this.ring = new Array<StrictlyEvent | undefined>(this.capacity).fill(undefined);
    if (options.sink !== undefined) this.listeners.add(options.sink);
  }

  /** Number of events currently retained in the ring. */
  get size(): number {
    return this.filled;
  }

  /** Number of events dropped due to overflow since construction. */
  get dropped(): number {
    return this.droppedCount;
  }

  /** Total events emitted since construction. */
  get emitted(): number {
    return this.emittedCount;
  }

  /** Register a subscriber. Returns an idempotent unsubscribe function. */
  subscribe(sink: EventSink): () => void {
    this.listeners.add(sink);
    return () => {
      this.listeners.delete(sink);
    };
  }

  /** Remove a previously registered subscriber. */
  unsubscribe(sink: EventSink): void {
    this.listeners.delete(sink);
  }

  /**
   * Publish an event.
   *
   * Never throws: subscriber errors are routed to `onListenerError`.
   */
  emit(event: StrictlyEvent): void {
    this.emittedCount += 1;
    this.store(event);

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        try {
          this.onListenerError?.(error, event);
        } catch {
          // A broken diagnostics hook must not break anything else.
        }
      }
    }
  }

  /** Remove and return every retained event, oldest first. */
  drain(): StrictlyEvent[] {
    const out: StrictlyEvent[] = [];
    const capacity = this.ring.length;
    for (let i = 0; i < this.filled; i += 1) {
      const event = this.ring[(this.head + i) % capacity];
      if (event !== undefined) out.push(event);
    }
    this.ring.fill(undefined);
    this.head = 0;
    this.filled = 0;
    return out;
  }

  /**
   * Return retained events without removing them.
   *
   * @param limit - Maximum number of most-recent events to return.
   */
  recent(limit = this.filled): readonly StrictlyEvent[] {
    const count = Math.min(limit, this.filled);
    const capacity = this.ring.length;
    const out: StrictlyEvent[] = [];
    const start = this.filled - count;
    for (let i = 0; i < count; i += 1) {
      const event = this.ring[(this.head + start + i) % capacity];
      if (event !== undefined) out.push(event);
    }
    return out;
  }

  /** Drop retained events and reset overflow counters. */
  clear(): void {
    this.ring.fill(undefined);
    this.head = 0;
    this.filled = 0;
    this.droppedCount = 0;
  }

  /** Remove all subscribers and buffered events. */
  dispose(): void {
    this.listeners.clear();
    this.clear();
  }

  /** Append to the ring, applying the overflow policy. */
  private store(event: StrictlyEvent): void {
    if (this.filled < this.capacity) {
      this.ring[(this.head + this.filled) % this.capacity] = event;
      this.filled += 1;
      return;
    }
    if (this.overflow === "drop-new") {
      this.droppedCount += 1;
      return;
    }
    // Overwrite the oldest slot and advance the head.
    this.ring[this.head] = event;
    this.head = (this.head + 1) % this.capacity;
    this.droppedCount += 1;
  }
}
