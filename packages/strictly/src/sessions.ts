/**
 * Session store.
 *
 * A single `Map` keyed by {@link SessionId} gives O(1) create/get/delete.
 * Two independent cleanup mechanisms keep memory bounded without blocking the
 * event loop:
 *
 * - **Capacity eviction** — least-recently-used sessions are dropped when
 *   `maxSessions` is exceeded.
 * - **Idle sweep** — `sweep()` inspects at most `sweepBudget` sessions per call
 *   and resumes where it left off, so a 10k-session store is never scanned in
 *   one tick.
 *
 * @packageDocumentation
 */

import type { SessionStoreConfig } from "./types/config.js";
import type { Milliseconds, SessionId } from "./types/primitives.js";

/** Why a session left the store. */
export type EvictionReason = "idle" | "capacity" | "closed" | "disposed";

/** Callback invoked whenever a session is removed. */
export type EvictionListener<T> = (
  sessionId: SessionId,
  value: T,
  reason: EvictionReason,
) => void;

/** Options for {@link SessionStore}. */
export interface SessionStoreOptions<T> {
  readonly config: SessionStoreConfig;
  /** Monotonic clock in milliseconds. */
  readonly now: () => number;
  /** Reads the last-activity timestamp from a stored value. */
  readonly lastSeen: (value: T) => number;
  /** Notified on every removal. Must not throw. */
  readonly onEvict?: EvictionListener<T>;
}

/** Outcome of {@link SessionStore.create}. */
export interface CreateResult<T> {
  readonly value: T;
  /** Session evicted to make room, or `null`. */
  readonly evicted: SessionId | null;
  readonly evictedValue: T | null;
}

/** Generic Map-backed session store with LRU + idle eviction. */
export class SessionStore<T> {
  private readonly map = new Map<SessionId, T>();
  private readonly config: SessionStoreConfig;
  private readonly now: () => number;
  private readonly lastSeen: (value: T) => number;
  private readonly onEvict: EvictionListener<T> | undefined;
  private cursor: Iterator<SessionId> | null = null;
  private disposed = false;

  constructor(options: SessionStoreOptions<T>) {
    this.config = options.config;
    this.now = options.now;
    this.lastSeen = options.lastSeen;
    this.onEvict = options.onEvict;
  }

  /** Number of live sessions. */
  get size(): number {
    return this.map.size;
  }

  /**
   * Insert a session, evicting the least-recently-used one when at capacity.
   *
   * Re-inserting an existing id replaces the value and refreshes its LRU
   * position.
   */
  create(sessionId: SessionId, value: T): CreateResult<T> {
    let evicted: SessionId | null = null;
    let evictedValue: T | null = null;

    if (!this.map.has(sessionId) && this.map.size >= this.config.maxSessions) {
      const oldest = this.map.keys().next();
      if (oldest.done !== true) {
        evicted = oldest.value;
        evictedValue = this.map.get(evicted) ?? null;
        this.map.delete(evicted);
        if (evictedValue !== null) this.onEvict?.(evicted, evictedValue, "capacity");
      }
    }

    this.map.delete(sessionId);
    this.map.set(sessionId, value);
    return { value, evicted, evictedValue };
  }

  /** Look up a session, refreshing its LRU position. */
  get(sessionId: SessionId): T | undefined {
    const value = this.map.get(sessionId);
    if (value === undefined) return undefined;
    // Move to the newest position (Map preserves insertion order).
    this.map.delete(sessionId);
    this.map.set(sessionId, value);
    return value;
  }

  /** Look up a session without touching its LRU position. */
  peek(sessionId: SessionId): T | undefined {
    return this.map.get(sessionId);
  }

  /** `true` when the session exists. */
  has(sessionId: SessionId): boolean {
    return this.map.has(sessionId);
  }

  /** Remove a session. Returns `true` when it existed. */
  delete(sessionId: SessionId, reason: EvictionReason = "closed"): boolean {
    const value = this.map.get(sessionId);
    if (value === undefined) return false;
    this.map.delete(sessionId);
    this.onEvict?.(sessionId, value, reason);
    return true;
  }

  /** Mark activity now, refreshing the LRU position. */
  touch(sessionId: SessionId): T | undefined {
    return this.get(sessionId);
  }

  /**
   * Evict idle sessions, examining at most `sweepBudget` entries.
   *
   * @returns Ids evicted by this call.
   */
  sweep(at: number = this.now()): readonly SessionId[] {
    if (this.disposed || this.map.size === 0) return EMPTY_IDS;

    const evicted: SessionId[] = [];
    let budget = this.config.sweepBudget;
    let iterator = this.cursor ?? this.map.keys();
    let exhausted = false;

    while (budget > 0) {
      const next = iterator.next();
      if (next.done === true) {
        exhausted = true;
        break;
      }
      budget -= 1;
      const sessionId = next.value;
      const value = this.map.get(sessionId);
      if (value === undefined) continue;
      if (at - this.lastSeen(value) > this.config.idleTtlMs) {
        this.map.delete(sessionId);
        this.onEvict?.(sessionId, value, "idle");
        evicted.push(sessionId);
      }
    }

    // Resume from the same iterator only when the budget cut the pass short.
    this.cursor = !exhausted && budget === 0 ? iterator : null;
    return evicted.length === 0 ? EMPTY_IDS : evicted;
  }

  /** Iterate all sessions without affecting LRU order. */
  values(): IterableIterator<T> {
    return this.map.values();
  }

  /** Iterate all session ids without affecting LRU order. */
  keys(): IterableIterator<SessionId> {
    return this.map.keys();
  }

  /** Remove everything, notifying with reason `"disposed"`. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [sessionId, value] of this.map) {
      this.onEvict?.(sessionId, value, "disposed");
    }
    this.map.clear();
    this.cursor = null;
  }
}

/** Shared empty array to avoid allocating on no-op sweeps. */
const EMPTY_IDS: readonly SessionId[] = Object.freeze([]);
