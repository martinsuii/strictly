/**
 * Token-bucket rate limiting.
 *
 * Buckets refill lazily on `consume()` using integer-millisecond deltas, so no
 * timers are involved and an idle session costs nothing. Fractional tokens are
 * accumulated internally to avoid the drift that integer-only refills cause at
 * low rates.
 *
 * @packageDocumentation
 */

import type { BucketConfig, RateConfig } from "./types/config.js";
import type { Milliseconds } from "./types/primitives.js";
import type { RateSnapshot } from "./types/session.js";

/** Result of a single {@link TokenBucket.consume}. */
export interface BucketDecision {
  /** `true` when the full cost was available and deducted. */
  readonly ok: boolean;
  /** Tokens available *after* the attempt (0 when refused). */
  readonly available: number;
  /** Bucket capacity. */
  readonly capacity: number;
  /** Milliseconds until `cost` tokens are available again. */
  readonly retryAfterMs: number;
}

/** A single lazily-refilled token bucket. */
export class TokenBucket {
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private tokens: number;
  private lastRefill: number;

  /**
   * @param config - Capacity and sustained refill rate.
   * @param now - Monotonic clock in milliseconds.
   */
  constructor(config: BucketConfig, now: number) {
    this.capacity = Math.max(0, config.capacity);
    this.refillPerMs = Math.max(0, config.refillPerSecond) / 1000;
    this.tokens = this.capacity;
    this.lastRefill = now;
  }

  /** Refill based on elapsed time. O(1), no timers. */
  private refill(now: number): void {
    if (now <= this.lastRefill) return;
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefill) * this.refillPerMs);
    this.lastRefill = now;
  }

  /** Current token count (refilled). */
  available(now: number): number {
    this.refill(now);
    return this.tokens;
  }

  /**
   * Attempt to spend `cost` tokens.
   *
   * The bucket is all-or-nothing: a refused consume leaves it untouched.
   */
  consume(cost: number, now: number): BucketDecision {
    this.refill(now);
    const requested = Math.max(1, cost);
    if (this.tokens >= requested) {
      this.tokens -= requested;
      return {
        ok: true,
        available: this.tokens,
        capacity: this.capacity,
        retryAfterMs: 0,
      };
    }
    const deficit = requested - this.tokens;
    return {
      ok: false,
      available: this.tokens,
      capacity: this.capacity,
      retryAfterMs: this.refillPerMs > 0 ? Math.ceil(deficit / this.refillPerMs) : Infinity,
    };
  }

  /** Diagnostic snapshot. */
  snapshot(key: string, now: number): RateSnapshot {
    return { key, available: this.available(now), capacity: this.capacity };
  }
}

/** Result of a {@link RateGuard.consume} call. */
export interface RateDecision {
  readonly allowed: boolean;
  /** Action bucket key that was charged. */
  readonly action: string;
  /** Decision for the per-message-type bucket. */
  readonly actionDecision: BucketDecision;
  /** Decision for the byte bucket, when `bytes` was supplied. */
  readonly byteDecision: BucketDecision | null;
  /** Longest retry delay across all charged buckets, in milliseconds. */
  readonly retryAfterMs: number;
}

/**
 * Per-action-class rate guard for one session.
 *
 * Buckets are created lazily on first use, so only action classes the client
 * actually sends consume memory.
 */
export class RateGuard {
  private readonly config: RateConfig;
  private readonly now: () => number;
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(config: RateConfig, now: () => number) {
    this.config = config;
    this.now = now;
  }

  private bucketFor(key: string): TokenBucket {
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      const config =
        key === "__bytes__" && this.config.byteBucket !== undefined
          ? this.config.byteBucket
          : (this.config.buckets[key] ?? this.config.defaultBucket);
      bucket = new TokenBucket(config, this.now());
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  /**
   * Charge one envelope.
   *
   * @param action - Envelope `type`; selects the bucket.
   * @param bytes - Optional wire size charged to the byte bucket.
   */
  consume(action: string, bytes?: number): RateDecision {
    const now = this.now();
    const actionDecision = this.bucketFor(action).consume(1, now);
    let byteDecision: BucketDecision | null = null;

    if (bytes !== undefined && bytes > 0 && this.config.byteBucket !== undefined) {
      byteDecision = this.bucketFor("__bytes__").consume(bytes, now);
    }

    const retryAfterMs = Math.max(actionDecision.retryAfterMs, byteDecision?.retryAfterMs ?? 0);
    return {
      allowed: actionDecision.ok && (byteDecision === null || byteDecision.ok),
      action,
      actionDecision,
      byteDecision,
      retryAfterMs,
    };
  }

  /** Diagnostic snapshot of every instantiated bucket. */
  snapshot(): readonly RateSnapshot[] {
    const now = this.now();
    const out: RateSnapshot[] = [];
    for (const [key, bucket] of this.buckets) {
      out.push(bucket.snapshot(key === "__bytes__" ? "bytes" : key, now));
    }
    return out;
  }

  /** Drop all buckets. */
  clear(): void {
    this.buckets.clear();
  }
}

/** Server timestamp at which a session's throttle should expire. */
export const throttleUntil = (now: Milliseconds, retryAfterMs: number): Milliseconds =>
  (now + Math.min(retryAfterMs, 60_000)) as Milliseconds;
