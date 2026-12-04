/**
 * Outbound backpressure and queueing.
 *
 * Unbounded outbound buffering is a denial-of-service vector: a slow client can
 * make the server accumulate gigabytes if it keeps sending. This queue enforces
 * watermarks against the transport's `bufferedAmount`:
 *
 * - below `highWatermark` → send immediately,
 * - above it → queue, dropping `cosmetic` traffic first,
 * - above `hardLimit`, or above it for longer than `maxOverflowMs` → close.
 *
 * The queue itself is capped (`maxQueue`), and `critical` frames may evict
 * `state`/`cosmetic` frames, never the other way round.
 *
 * @packageDocumentation
 */

/** Delivery class. Lower-value messages are dropped first. */
export type Priority = "critical" | "state" | "cosmetic";

/** Configuration for {@link OutboundQueue}. */
export interface BackpressureConfig {
  /** Start queueing when the transport buffer exceeds this. @default 64 * 1024 */
  readonly highWatermark: number;
  /** Resume sending when the buffer drops to or below this. @default 16 * 1024 */
  readonly lowWatermark: number;
  /** Close the connection when the buffer exceeds this. @default 1024 * 1024 */
  readonly hardLimit: number;
  /** Maximum queued messages across all priorities. @default 512 */
  readonly maxQueue: number;
  /** Close after this long above `hardLimit`. @default 5_000 */
  readonly maxOverflowMs: number;
  /** Close code used on overflow. @default 1013 (try again later) */
  readonly closeCode: number;
}

/** Transport used by the queue. */
export interface BackpressureTarget {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Current buffered bytes, if the transport exposes it. */
  readonly bufferedAmount?: number;
}

/** Default backpressure thresholds. */
export const defaultBackpressureConfig: BackpressureConfig = Object.freeze({
  highWatermark: 64 * 1024,
  lowWatermark: 16 * 1024,
  hardLimit: 1024 * 1024,
  maxQueue: 512,
  maxOverflowMs: 5_000,
  closeCode: 1013,
});

/** What happened to one outbound message. */
export type SendOutcome = "sent" | "queued" | "dropped" | "closed";

/** Counters exposed for metrics and tests. */
export interface BackpressureStats {
  readonly queued: number;
  readonly sent: number;
  readonly dropped: number;
  readonly highestBuffered: number;
  readonly closed: boolean;
}

/** Bounded, priority-aware outbound queue. */
export class OutboundQueue {
  private readonly config: BackpressureConfig;
  private readonly target: BackpressureTarget;
  private readonly now: () => number;
  private readonly queues: Record<Priority, (string | Uint8Array)[]> = {
    critical: [],
    state: [],
    cosmetic: [],
  };

  private queuedCount = 0;
  private sentCount = 0;
  private droppedCount = 0;
  private highestBuffered = 0;
  private overflowSince: number | null = null;
  private closed = false;

  constructor(config: Partial<BackpressureConfig> = {}, target: BackpressureTarget, now: () => number = () => Date.now()) {
    const merged = { ...defaultBackpressureConfig, ...config };
    // A low watermark above the high watermark would drain the queue while the
    // transport is still congested, so clamp it.
    this.config = {
      ...merged,
      lowWatermark: Math.min(merged.lowWatermark, merged.highWatermark),
    };
    this.target = target;
    this.now = now;
  }

  /** Messages currently waiting to be sent. */
  get queued(): number {
    return this.queuedCount;
  }

  /** `true` once the queue has closed the connection. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Current counters. */
  get stats(): BackpressureStats {
    return {
      queued: this.queuedCount,
      sent: this.sentCount,
      dropped: this.droppedCount,
      highestBuffered: this.highestBuffered,
      closed: this.closed,
    };
  }

  /**
   * Send or queue one message.
   *
   * @param priority - Delivery class; controls drop order under pressure.
   * @param data - Already-serialised frame.
   */
  send(priority: Priority, data: string | Uint8Array): SendOutcome {
    if (this.closed) return "closed";

    const buffered = this.buffered();
    if (buffered > this.highestBuffered) this.highestBuffered = buffered;

    if (buffered > this.config.hardLimit) {
      const since = this.overflowSince ?? this.now();
      this.overflowSince = since;
      if (this.now() - since >= this.config.maxOverflowMs) {
        this.close("outbound buffer overflow");
        return "closed";
      }
    } else {
      this.overflowSince = null;
    }

    // Try to drain anything that was waiting before adding more pressure.
    this.flush();

    if (this.buffered() < this.config.highWatermark) {
      return this.write(data);
    }

    return this.enqueue(priority, data);
  }

  /**
   * Attempt to send queued messages in priority order while the transport is
   * below `lowWatermark`. Safe to call from a drain/close handler or a tick.
   *
   * @returns Number of messages written.
   */
  flush(): number {
    if (this.closed) return 0;
    let written = 0;
    while (this.queuedCount > 0 && this.buffered() <= this.config.lowWatermark) {
      const next = this.shift();
      if (next === null) break;
      const outcome = this.write(next);
      if (outcome !== "sent") break;
      written += 1;
    }
    return written;
  }

  /** Close the transport and drop everything buffered locally. */
  close(reason = "backpressure"): void {
    if (this.closed) return;
    this.closed = true;
    this.clear();
    try {
      this.target.close(this.config.closeCode, reason);
    } catch {
      // Closing an already-dead socket is not an error.
    }
  }

  /** Drop all queued messages without closing the transport. */
  clear(): void {
    this.queues.critical.length = 0;
    this.queues.state.length = 0;
    this.queues.cosmetic.length = 0;
    this.queuedCount = 0;
  }

  /** Current buffered bytes reported by the transport. */
  private buffered(): number {
    const value = this.target.bufferedAmount;
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  /** Write straight to the transport, tracking failures as drops. */
  private write(data: string | Uint8Array): SendOutcome {
    try {
      this.target.send(data);
      this.sentCount += 1;
      return "sent";
    } catch {
      this.droppedCount += 1;
      return "dropped";
    }
  }

  /** Queue with priority-aware eviction. */
  private enqueue(priority: Priority, data: string | Uint8Array): SendOutcome {
    if (this.queuedCount >= this.config.maxQueue) {
      // Make room by evicting the least important queued message.
      if (priority === "critical" && this.evictOne(["cosmetic", "state"])) {
        // room made
      } else if (priority === "state" && this.evictOne(["cosmetic"])) {
        // room made
      } else {
        this.droppedCount += 1;
        return "dropped";
      }
    }

    this.queues[priority].push(data);
    this.queuedCount += 1;
    return "queued";
  }

  /** Drop one message from the first non-empty queue in `order`. */
  private evictOne(order: readonly Priority[]): boolean {
    for (const priority of order) {
      const queue = this.queues[priority];
      if (queue.length > 0) {
        queue.shift();
        this.queuedCount -= 1;
        this.droppedCount += 1;
        return true;
      }
    }
    return false;
  }

  /** Pop the highest-priority queued message. */
  private shift(): string | Uint8Array | null {
    for (const priority of ["critical", "state", "cosmetic"] as const) {
      const queue = this.queues[priority];
      if (queue.length > 0) {
        const item = queue.shift();
        this.queuedCount -= 1;
        return item ?? null;
      }
    }
    return null;
  }
}
