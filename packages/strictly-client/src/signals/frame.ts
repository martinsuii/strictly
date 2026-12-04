/**
 * Frame-timing signal.
 *
 * A healthy game loop produces a steady stream of `requestAnimationFrame`
 * callbacks. Long gaps while the tab is visible, or a `performance.now()` value
 * that moves backwards, are worth recording — they can indicate a stalled or
 * instrumented page. They are *not* proof of cheating: GC pauses, background
 * throttling, and slow hardware all cause stalls.
 *
 * @packageDocumentation
 */

import { resolveEnv } from "../env.js";
import type { ClientEnv } from "../env.js";
import type { Signal, SignalDraft, SignalOptions } from "./types.js";
import { emitDraft } from "./types.js";

/** Options for {@link FrameSignal}. */
export interface FrameSignalOptions extends SignalOptions {
  /** Gap that counts as a stall. @default 250 */
  readonly stallThresholdMs?: number;
  /** Minimum time between stall reports. @default 1_000 */
  readonly reportCooldownMs?: number;
  /** Stop sampling after this many frames (0 = unlimited). @default 0 */
  readonly maxFrames?: number;
}

/** Frame statistics. */
export interface FrameStats {
  readonly frames: number;
  readonly maxGapMs: number;
  readonly stalls: number;
  readonly clockRegressions: number;
  readonly lastTimestamp: number | null;
}

/** Watches rAF cadence and clock monotonicity. */
export class FrameSignal implements Signal {
  private readonly env: ClientEnv;
  private readonly emit: ((draft: SignalDraft) => void) | undefined;
  private readonly stallThresholdMs: number;
  private readonly reportCooldownMs: number;
  private readonly maxFrames: number;

  private handle: number | null = null;
  private active = false;
  private lastFrameAt: number | null = null;
  private lastReportAt = Number.NEGATIVE_INFINITY;
  private frames = 0;
  private maxGapMs = 0;
  private stalls = 0;
  private clockRegressions = 0;
  private lastTimestamp: number | null = null;

  constructor(options: FrameSignalOptions = {}) {
    this.env = resolveEnv(options);
    this.emit = options.emit;
    this.stallThresholdMs = Math.max(16, options.stallThresholdMs ?? 250);
    this.reportCooldownMs = Math.max(0, options.reportCooldownMs ?? 1_000);
    this.maxFrames = Math.max(0, options.maxFrames ?? 0);
  }

  get running(): boolean {
    return this.active;
  }

  /** Current frame statistics. */
  get stats(): FrameStats {
    return {
      frames: this.frames,
      maxGapMs: this.maxGapMs,
      stalls: this.stalls,
      clockRegressions: this.clockRegressions,
      lastTimestamp: this.lastTimestamp,
    };
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.schedule();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.handle !== null && this.env.cancelFrame !== null) {
      try {
        this.env.cancelFrame(this.handle);
      } catch {
        // Ignore.
      }
    }
    this.handle = null;
  }

  /** Process one timestamp sample (also used by tests without rAF). */
  sample(timestamp: number): void {
    this.frames += 1;

    const wall = this.env.now();
    if (this.lastTimestamp !== null && wall < this.lastTimestamp) {
      this.clockRegressions += 1;
      emitDraft(this.emit, {
        code: "frame.clock_regression",
        severity: "warn",
        detail: { previous: this.lastTimestamp, current: wall },
      });
      this.lastTimestamp = wall;
      return;
    }
    this.lastTimestamp = wall;

    if (this.lastFrameAt !== null) {
      const gap = timestamp - this.lastFrameAt;
      if (gap > this.maxGapMs) this.maxGapMs = gap;

      const hidden = this.env.document?.hidden === true;
      if (!hidden && gap > this.stallThresholdMs) {
        this.stalls += 1;
        if (wall - this.lastReportAt >= this.reportCooldownMs) {
          this.lastReportAt = wall;
          emitDraft(this.emit, {
            code: "frame.stall",
            severity: "notice",
            detail: { gapMs: Math.round(gap), thresholdMs: this.stallThresholdMs },
          });
        }
      }
    }

    this.lastFrameAt = timestamp;

    if (this.maxFrames > 0 && this.frames >= this.maxFrames) {
      this.stop();
    }
  }

  private schedule(): void {
    if (!this.active) return;
    if (this.env.requestFrame === null) {
      // No rAF (SSR/test host): sampling must be driven manually via sample().
      return;
    }
    this.handle = this.env.requestFrame((timestamp) => {
      this.handle = null;
      if (!this.active) return;
      try {
        this.sample(timestamp);
      } catch {
        // A throwing emit listener must not kill the loop.
      }
      this.schedule();
    });
  }
}
