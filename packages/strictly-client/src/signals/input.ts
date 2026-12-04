/**
 * Input-cadence signal.
 *
 * Looks for machine-like input patterns:
 *
 * - untrusted/synthetic events (`event.isTrusted === false`, zero-detail clicks),
 * - suspiciously uniform key intervals (low coefficient of variation),
 * - impossible chord sizes (more simultaneous keys than a human can hold),
 * - near-perfect pointer straightness over many samples.
 *
 * Every heuristic here is *noisy by nature*. Mouse jitter, assistive devices,
 * and high-polling-rate hardware all shift these numbers, so the server must
 * treat them as low-weight corroboration only.
 *
 * @packageDocumentation
 */

import { on, resolveEnv } from "../env.js";
import type { ClientEnv, ClientEvent } from "../env.js";
import type { Signal, SignalDraft, SignalOptions } from "./types.js";
import { emitDraft } from "./types.js";

/** Options for {@link InputSignal}. */
export interface InputSignalOptions extends SignalOptions {
  /** Samples kept for cadence/straightness statistics. @default 32 */
  readonly windowSize?: number;
  /** Minimum samples before statistics are evaluated. @default 12 */
  readonly minSamples?: number;
  /** Coefficient of variation below which cadence is "uniform". @default 0.05 */
  readonly uniformCvThreshold?: number;
  /** Straightness above which a pointer path is "too straight". @default 0.995 */
  readonly straightnessThreshold?: number;
  /** Keys held simultaneously before an "impossible chord" is reported. @default 4 */
  readonly maxChord?: number;
}

/** Running input statistics, exposed for hosts/diagnostics. */
export interface InputStats {
  readonly keyEvents: number;
  readonly pointerEvents: number;
  readonly syntheticEvents: number;
  readonly meanIntervalMs: number;
  readonly intervalCv: number;
  readonly straightness: number;
  readonly maxChordSeen: number;
}

/** Observes keyboard/pointer cadence and reports anomalies. */
export class InputSignal implements Signal {
  private readonly env: ClientEnv;
  private readonly emit: ((draft: SignalDraft) => void) | undefined;
  private readonly windowSize: number;
  private readonly minSamples: number;
  private readonly uniformCvThreshold: number;
  private readonly straightnessThreshold: number;
  private readonly maxChord: number;

  private readonly intervals: number[] = [];
  private readonly points: { x: number; y: number }[] = [];
  private readonly keysDown = new Set<string>();
  private removers: (() => void)[] = [];

  private lastKeyAt: number | null = null;
  private keyEvents = 0;
  private pointerEvents = 0;
  private syntheticEvents = 0;
  private maxChordSeen = 0;
  private active = false;

  constructor(options: InputSignalOptions = {}) {
    this.env = resolveEnv(options);
    this.emit = options.emit;
    this.windowSize = Math.max(4, options.windowSize ?? 32);
    this.minSamples = Math.max(2, options.minSamples ?? 12);
    this.uniformCvThreshold = options.uniformCvThreshold ?? 0.05;
    this.straightnessThreshold = options.straightnessThreshold ?? 0.995;
    this.maxChord = options.maxChord ?? 4;
  }

  get running(): boolean {
    return this.active;
  }

  /** Current statistics. */
  get stats(): InputStats {
    const cadence = this.cadence();
    return {
      keyEvents: this.keyEvents,
      pointerEvents: this.pointerEvents,
      syntheticEvents: this.syntheticEvents,
      meanIntervalMs: cadence.mean,
      intervalCv: cadence.cv,
      straightness: this.straightness(),
      maxChordSeen: this.maxChordSeen,
    };
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    const win = this.env.window;

    this.removers = [
      on(win, "keydown", (event) => {
        this.onKey(event, true);
      }),
      on(win, "keyup", (event) => {
        this.onKey(event, false);
      }),
      on(win, "pointerdown", (event) => {
        this.onPointer(event);
      }),
      on(win, "pointermove", (event) => {
        this.onPointer(event);
      }),
      on(win, "click", (event) => {
        if (event.detail === 0) {
          this.syntheticEvents += 1;
          emitDraft(this.emit, {
            code: "input.synthetic_click",
            severity: "warn",
            detail: { detail: 0 },
          });
        }
      }),
    ];
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    for (const remove of this.removers.splice(0)) remove();
    this.keysDown.clear();
  }

  /** Reset accumulated statistics without detaching listeners. */
  reset(): void {
    this.intervals.length = 0;
    this.points.length = 0;
    this.keysDown.clear();
    this.lastKeyAt = null;
    this.keyEvents = 0;
    this.pointerEvents = 0;
    this.syntheticEvents = 0;
    this.maxChordSeen = 0;
  }

  private onKey(event: ClientEvent, down: boolean): void {
    this.keyEvents += 1;

    if (event.isTrusted === false) {
      this.syntheticEvents += 1;
      emitDraft(this.emit, {
        code: "input.untrusted_event",
        severity: "warn",
        detail: { kind: down ? "keydown" : "keyup" },
      });
    }

    if (down) {
      const key = event.key ?? event.code ?? "?";
      this.keysDown.add(key);
      if (this.keysDown.size > this.maxChordSeen) this.maxChordSeen = this.keysDown.size;
      if (this.keysDown.size > this.maxChord) {
        emitDraft(this.emit, {
          code: "input.impossible_chord",
          severity: "warn",
          detail: { keys: this.keysDown.size, max: this.maxChord },
        });
      }
    } else {
      this.keysDown.delete(event.key ?? event.code ?? "?");
    }

    const now = this.env.now();
    if (this.lastKeyAt !== null && down) {
      const interval = now - this.lastKeyAt;
      if (interval >= 0 && interval < 10_000) {
        this.intervals.push(interval);
        if (this.intervals.length > this.windowSize) this.intervals.shift();
      }
    }
    if (down) this.lastKeyAt = now;

    this.evaluateCadence();
  }

  private onPointer(event: ClientEvent): void {
    this.pointerEvents += 1;

    if (event.isTrusted === false) {
      this.syntheticEvents += 1;
      emitDraft(this.emit, {
        code: "input.untrusted_event",
        severity: "warn",
        detail: { kind: "pointer" },
      });
    }

    if (typeof event.clientX !== "number" || typeof event.clientY !== "number") return;
    this.points.push({ x: event.clientX, y: event.clientY });
    if (this.points.length > this.windowSize) this.points.shift();

    if (this.points.length >= this.minSamples) {
      const straightness = this.straightness();
      if (straightness > this.straightnessThreshold) {
        emitDraft(this.emit, {
          code: "input.straight_pointer",
          severity: "notice",
          detail: { straightness: Number(straightness.toFixed(4)), samples: this.points.length },
        });
        // Report once per window rather than on every sample.
        this.points.length = 0;
      }
    }
  }

  /** Evaluate uniformity once enough intervals are collected. */
  private evaluateCadence(): void {
    if (this.intervals.length < this.minSamples) return;
    const cadence = this.cadence();
    if (cadence.mean > 0 && cadence.cv < this.uniformCvThreshold) {
      emitDraft(this.emit, {
        code: "input.uniform_cadence",
        severity: "notice",
        detail: {
          meanMs: Number(cadence.mean.toFixed(2)),
          cv: Number(cadence.cv.toFixed(4)),
          samples: this.intervals.length,
        },
      });
      this.intervals.length = 0;
    }
  }

  /** Mean/stddev/coefficient-of-variation of key intervals. */
  private cadence(): { mean: number; stddev: number; cv: number } {
    const n = this.intervals.length;
    if (n === 0) return { mean: 0, stddev: 0, cv: Number.POSITIVE_INFINITY };
    let sum = 0;
    for (const value of this.intervals) sum += value;
    const mean = sum / n;
    if (n < 2) return { mean, stddev: 0, cv: Number.POSITIVE_INFINITY };
    let variance = 0;
    for (const value of this.intervals) variance += (value - mean) ** 2;
    const stddev = Math.sqrt(variance / n);
    return { mean, stddev, cv: mean === 0 ? Number.POSITIVE_INFINITY : stddev / mean };
  }

  /** Direct endpoint distance divided by path length over the sample window. */
  private straightness(): number {
    if (this.points.length < 2) return 0;
    const first = this.points[0];
    const last = this.points[this.points.length - 1];
    if (first === undefined || last === undefined) return 0;

    let path = 0;
    for (let i = 1; i < this.points.length; i += 1) {
      const a = this.points[i - 1];
      const b = this.points[i];
      if (a === undefined || b === undefined) continue;
      path += Math.hypot(b.x - a.x, b.y - a.y);
    }
    const direct = Math.hypot(last.x - first.x, last.y - first.y);
    return path === 0 ? 0 : direct / path;
  }
}
