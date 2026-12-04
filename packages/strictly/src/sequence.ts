/**
 * Sequence and nonce replay protection.
 *
 * Two independent mechanisms:
 *
 * - {@link SequenceGuard} tracks a watermark plus a sliding bit window per
 *   stream, so a bounded amount of out-of-order delivery is accepted while
 *   duplicates and stale messages are rejected. O(1) time and memory per
 *   message (the window is a single `bigint`).
 * - {@link NonceCache} remembers recently seen nonces in insertion order with a
 *   TTL, giving O(1) `claim()` and bounded memory under nonce-flood attacks.
 *
 * @packageDocumentation
 */

import type { SequenceConfig } from "./types/config.js";
import type { StreamSnapshot } from "./types/session.js";

/** Classification of one sequence number. */
export type SequenceStatus = "accept" | "duplicate" | "backwards" | "out_of_window" | "invalid";

/** Result of {@link SequenceGuard.check}. */
export interface SequenceCheckResult {
  readonly status: SequenceStatus;
  readonly stream: string;
  readonly seq: number;
  /** Highest accepted sequence for the stream at the time of the check. */
  readonly watermark: number;
  /** `true` when an in-window, out-of-order message was accepted. */
  readonly reordered: boolean;
}

/** Per-stream bookkeeping. */
interface StreamState {
  watermark: number;
  /** Bit i set ⇒ `watermark - i` has been seen. Bit 0 is the watermark itself. */
  window: bigint;
  reordered: number;
  replays: number;
}

/** Result of {@link NonceCache.claim}. */
export type NonceClaim = "new" | "reuse";

/** Replay-window guard with an optional strict-monotonic mode. */
export class SequenceGuard {
  private readonly bits: number;
  private readonly mask: bigint;
  private readonly strict: boolean;
  private readonly streams = new Map<string, StreamState>();

  /** @param config - Replay window width and strictness. */
  constructor(config: SequenceConfig) {
    this.bits = Math.min(64, Math.max(1, Math.trunc(config.replayWindowBits)));
    this.mask = (1n << BigInt(this.bits)) - 1n;
    this.strict = config.strictMonotonic;
  }

  /**
   * Validate a sequence number for a stream.
   *
   * State is created lazily on first use, so a session with no sequenced
   * traffic pays nothing.
   *
   * @param stream - Logical stream name.
   * @param seq - Non-negative integer sequence number.
   */
  check(stream: string, seq: number): SequenceCheckResult {
    if (!Number.isSafeInteger(seq) || seq < 0) {
      return {
        status: "invalid",
        stream,
        seq,
        watermark: this.streams.get(stream)?.watermark ?? -1,
        reordered: false,
      };
    }

    let state = this.streams.get(stream);
    if (state === undefined) {
      state = { watermark: seq, window: 1n, reordered: 0, replays: 0 };
      this.streams.set(stream, state);
      return { status: "accept", stream, seq, watermark: seq, reordered: false };
    }

    if (seq > state.watermark) {
      const delta = seq - state.watermark;
      state.window =
        delta >= this.bits
          ? 1n
          : (((state.window << BigInt(delta)) | 1n) & this.mask);
      state.watermark = seq;
      return { status: "accept", stream, seq, watermark: seq, reordered: false };
    }

    if (this.strict) {
      state.replays += 1;
      return {
        status: seq === state.watermark ? "duplicate" : "backwards",
        stream,
        seq,
        watermark: state.watermark,
        reordered: false,
      };
    }

    const distance = state.watermark - seq;
    if (distance >= this.bits) {
      state.replays += 1;
      return {
        status: "out_of_window",
        stream,
        seq,
        watermark: state.watermark,
        reordered: false,
      };
    }

    const bit = 1n << BigInt(distance);
    if ((state.window & bit) !== 0n) {
      state.replays += 1;
      return {
        status: "duplicate",
        stream,
        seq,
        watermark: state.watermark,
        reordered: false,
      };
    }

    state.window |= bit;
    state.reordered += 1;
    return { status: "accept", stream, seq, watermark: state.watermark, reordered: true };
  }

  /** Snapshot every tracked stream (ordered by first-seen). */
  snapshot(): readonly StreamSnapshot[] {
    const out: StreamSnapshot[] = [];
    for (const [stream, state] of this.streams) {
      out.push({
        stream,
        watermark: state.watermark,
        reordered: state.reordered,
        replays: state.replays,
      });
    }
    return out;
  }

  /** Drop one stream or all streams. */
  reset(stream?: string): void {
    if (stream === undefined) this.streams.clear();
    else this.streams.delete(stream);
  }
}

/**
 * Bounded, TTL-based nonce cache.
 *
 * Insertion order is used for eviction, which (unlike a true LRU) cannot be
 * gamed by repeatedly replaying old nonces to keep them resident.
 */
export class NonceCache {
  private readonly capacity: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();

  /**
   * @param capacity - Maximum remembered nonces.
   * @param ttlMs - How long a nonce stays claimed.
   * @param now - Monotonic clock in milliseconds.
   */
  constructor(capacity: number, ttlMs: number, now: () => number) {
    this.capacity = Math.max(1, Math.trunc(capacity));
    this.ttlMs = Math.max(1, ttlMs);
    this.now = now;
  }

  /**
   * Claim a nonce.
   *
   * @returns `"new"` the first time a nonce is seen, `"reuse"` on every repeat
   *   while it is still remembered.
   */
  claim(nonce: string): NonceClaim {
    const now = this.now();
    const expiresAt = this.seen.get(nonce);
    if (expiresAt !== undefined && expiresAt > now) {
      // Refresh so a slow attacker cannot outlast the TTL.
      this.seen.delete(nonce);
      this.seen.set(nonce, now + this.ttlMs);
      return "reuse";
    }
    if (expiresAt !== undefined) this.seen.delete(nonce);

    while (this.seen.size >= this.capacity) {
      const oldest = this.seen.keys().next();
      if (oldest.done === true) break;
      this.seen.delete(oldest.value);
    }
    this.seen.set(nonce, now + this.ttlMs);
    return "new";
  }

  /** Number of currently remembered nonces. */
  get size(): number {
    return this.seen.size;
  }

  /** Drop all remembered nonces. */
  clear(): void {
    this.seen.clear();
  }
}

/**
 * Non-cryptographic fingerprint for logging a nonce without storing it.
 *
 * FNV-1a 32-bit, rendered as 8 hex characters. Collisions are irrelevant for
 * this use (log correlation only) and the function is allocation-light.
 */
export const nonceFingerprint = (nonce: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < nonce.length; i += 1) {
    hash ^= nonce.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};
