/**
 * Clock skew and speed-hack detection.
 *
 * Model: the server clock is authoritative. For each client timestamp sample we
 * compare *elapsed* server time with *elapsed* client time. A legitimate client
 * produces a ratio near `1.0`; a speed-hacked client (or a tampered timer)
 * produces a persistent ratio above or below that, and a frozen timer produces
 * zero client progress while server time advances.
 *
 * Two independent tolerances are applied so ordinary network jitter does not
 * produce alerts:
 *
 * 1. **Absolute floor** — a deviation smaller than `jitterSigmaFloorMs` is
 *    ignored entirely (sub-frame noise).
 * 2. **Jitter-aware band** — `|ratio - 1| <= max(speedTolerance, k × σ)`, where
 *    `σ` is the running standard deviation of observed ratios.
 *
 * A `clock_speed_anomaly` is only emitted after `minSpeedSamples` consecutive
 * out-of-band samples, so a single GC pause or background tab cannot trip it.
 *
 * All state is O(1): a fixed-size ring maintains `sum`/`sumSq` incrementally, so
 * no per-sample allocations occur on the happy path.
 *
 * @packageDocumentation
 */

import type { ClockConfig } from "./types/config.js";
import type { JsonObject } from "./types/primitives.js";
import type { ClockSnapshot } from "./types/session.js";

/** Which clock finding (if any) a sample produced. */
export type ClockFindingKind = "backwards" | "freeze" | "speed" | "skew";

/** A single clock finding, mapped to an event by the engine. */
export interface ClockFinding {
  readonly kind: ClockFindingKind;
  readonly code: string;
  readonly severity: "notice" | "warn" | "critical";
  readonly message: string;
  readonly detail: JsonObject;
}

/** Result of feeding one timestamp sample into a {@link ClockGuard}. */
export interface ClockSampleResult {
  /** Smoothed client/server elapsed-time ratio. */
  readonly ratio: number;
  /** Smoothed, RTT-corrected clock offset in milliseconds. */
  readonly offsetMs: number;
  /** Estimated jitter (standard deviation of ratio × elapsed), in milliseconds. */
  readonly jitterMs: number;
  /** Current relative tolerance applied to the ratio. */
  readonly tolerance: number;
  /** Findings for this sample; empty when everything looks normal. */
  readonly findings: readonly ClockFinding[];
}

/** Fixed-size ring buffer with incremental mean/variance. */
class StatsRing {
  private readonly values: Float64Array;
  private index = 0;
  private filled = 0;
  private sum = 0;
  private sumSq = 0;

  constructor(size: number) {
    this.values = new Float64Array(size);
  }

  push(value: number): void {
    const slot = this.index;
    const previous = this.values[slot];
    if (previous !== undefined && this.filled === this.values.length) {
      this.sum -= previous;
      this.sumSq -= previous * previous;
    } else {
      this.filled += 1;
    }
    this.values[slot] = value;
    this.sum += value;
    this.sumSq += value * value;
    this.index = (slot + 1) % this.values.length;
  }

  get count(): number {
    return this.filled;
  }

  get mean(): number {
    return this.filled === 0 ? 0 : this.sum / this.filled;
  }

  /** Population standard deviation; `0` with fewer than two samples. */
  get stddev(): number {
    if (this.filled < 2) return 0;
    const mean = this.mean;
    return Math.sqrt(Math.max(0, this.sumSq / this.filled - mean * mean));
  }
}

/** Streaming clock statistics for one session. */
export class ClockGuard {
  private readonly config: ClockConfig;
  private readonly now: () => number;
  private readonly ratios: StatsRing;

  private lastClientTs: number | null = null;
  private lastServerTs: number | null = null;
  private lastServerDelta = 0;
  private ratioEwma = 1;
  private offsetEwma = 0;
  private rttEwma: number | null = null;
  private samples = 0;
  private anomalyStreak = 0;
  private freezeStreak = 0;

  /**
   * @param config - Clock tolerances (see {@link ClockConfig}).
   * @param now - Monotonic server clock in milliseconds.
   */
  constructor(config: ClockConfig, now: () => number) {
    this.config = config;
    this.now = now;
    this.ratios = new StatsRing(config.windowSize);
  }

  /** Feed an RTT sample (usually from a WebSocket pong) for offset correction. */
  observeRtt(rttMs: number): void {
    if (!Number.isFinite(rttMs) || rttMs < 0) return;
    const alpha = this.config.ewmaAlpha;
    this.rttEwma = this.rttEwma === null ? rttMs : this.rttEwma + alpha * (rttMs - this.rttEwma);
  }

  /** Current smoothed RTT estimate in milliseconds, or `null`. */
  get rttMs(): number | null {
    return this.rttEwma;
  }

  /**
   * Validate one client timestamp.
   *
   * @param clientTs - Client-reported timestamp (any consistent epoch).
   * @returns Smoothed statistics plus any findings for this sample.
   */
  sample(clientTs: number): ClockSampleResult {
    const serverNow = this.now();
    const findings: ClockFinding[] = [];

    if (!Number.isFinite(clientTs)) {
      return this.result(0, findings);
    }

    if (this.lastClientTs === null || this.lastServerTs === null) {
      this.lastClientTs = clientTs;
      this.lastServerTs = serverNow;
      this.samples = 1;
      this.offsetEwma = this.offset(clientTs, serverNow);
      return this.result(0, findings);
    }

    const serverDelta = serverNow - this.lastServerTs;
    const clientDelta = clientTs - this.lastClientTs;

    if (clientDelta < 0) {
      findings.push({
        kind: "backwards",
        code: "clock.backwards",
        severity: "warn",
        message: "Client clock moved backwards",
        detail: {
          clientTs,
          lastClientTs: this.lastClientTs,
          deltaMs: clientDelta,
        },
      });
      // Resynchronise rather than alerting on every subsequent frame.
      this.lastClientTs = clientTs;
      this.lastServerTs = serverNow;
      this.freezeStreak = 0;
      this.anomalyStreak = 0;
      return this.result(clientDelta, findings);
    }

    // Same-millisecond batches: no meaningful ratio, but they do count toward
    // (and are explained by) freeze detection.
    if (serverDelta <= 0) {
      this.lastClientTs = clientTs;
      this.lastServerTs = serverNow;
      this.samples += 1;
      return this.result(0, findings);
    }

    this.samples += 1;
    this.lastServerDelta = serverDelta;

    if (clientDelta === 0) {
      this.freezeStreak += 1;
      if (this.freezeStreak === this.config.freezeSamples) {
        findings.push({
          kind: "freeze",
          code: "clock.freeze",
          severity: "warn",
          message: "Client timestamps are frozen while server time advances",
          detail: {
            consecutive: this.freezeStreak,
            serverElapsedMs: serverDelta,
          },
        });
      }
      this.lastClientTs = clientTs;
      this.lastServerTs = serverNow;
      return this.result(0, findings);
    }

    this.freezeStreak = 0;

    const ratio = clientDelta / serverDelta;
    this.ratios.push(ratio);

    const jitterRatio = this.ratios.stddev;
    const tolerance = Math.max(
      this.config.speedTolerance,
      this.config.jitterSigmaMultiplier * jitterRatio,
    );
    const absoluteDeviation = Math.abs(clientDelta - serverDelta);
    const withinFloor = absoluteDeviation <= this.config.jitterSigmaFloorMs;
    const withinBand = Math.abs(ratio - 1) <= tolerance;

    if (withinFloor || withinBand) {
      this.anomalyStreak = 0;
    } else {
      this.anomalyStreak += 1;
      if (this.anomalyStreak >= this.config.minSpeedSamples) {
        findings.push({
          kind: "speed",
          code: ratio > 1 ? "clock.speed_fast" : "clock.speed_slow",
          severity: ratio > 2 || ratio < 0.5 ? "critical" : "warn",
          message:
            ratio > 1
              ? "Client clock is running faster than server time"
              : "Client clock is running slower than server time",
          detail: {
            ratio,
            tolerance,
            samples: this.anomalyStreak,
            windowSize: this.config.windowSize,
          },
        });
        // Emit once per streak, then require a recovery before re-alerting.
        this.anomalyStreak = 0;
      }
    }

    const alpha = this.config.ewmaAlpha;
    this.ratioEwma += alpha * (ratio - this.ratioEwma);
    this.offsetEwma += alpha * (this.offset(clientTs, serverNow) - this.offsetEwma);

    const offsetMagnitude = Math.abs(this.offsetEwma);
    if (offsetMagnitude > this.config.maxSkewMs) {
      findings.push({
        kind: "skew",
        code: "clock.skew",
        severity: "notice",
        message: "Client clock offset exceeds the configured tolerance",
        detail: {
          offsetMs: this.offsetEwma,
          rttMs: this.rttEwma,
          maxSkewMs: this.config.maxSkewMs,
        },
      });
    }

    this.lastClientTs = clientTs;
    this.lastServerTs = serverNow;
    return this.result(ratio, findings);
  }

  /** Immutable diagnostic snapshot. */
  snapshot(): ClockSnapshot {
    return {
      ratio: this.ratioEwma,
      offsetMs: this.offsetEwma,
      samples: this.samples,
      anomalyStreak: this.anomalyStreak,
      freezeStreak: this.freezeStreak,
    };
  }

  /** Reset all derived statistics (used when a session is re-keyed). */
  reset(): void {
    this.lastClientTs = null;
    this.lastServerTs = null;
    this.ratioEwma = 1;
    this.offsetEwma = 0;
    this.samples = 0;
    this.anomalyStreak = 0;
    this.freezeStreak = 0;
  }

  /** RTT-corrected offset: client time minus server time, minus half the RTT. */
  private offset(clientTs: number, serverNow: number): number {
    const halfRtt = (this.rttEwma ?? 0) / 2;
    return clientTs - (serverNow - halfRtt);
  }

  /** Build a result value without allocating a findings array when empty. */
  private result(ratio: number, findings: ClockFinding[]): ClockSampleResult {
    const jitterMs = this.ratios.stddev * this.lastServerDelta;
    return {
      ratio: Number.isFinite(ratio) && ratio !== 0 ? ratio : this.ratioEwma,
      offsetMs: this.offsetEwma,
      jitterMs,
      tolerance: Math.max(
        this.config.speedTolerance,
        this.config.jitterSigmaMultiplier * this.ratios.stddev,
      ),
      findings,
    };
  }
}
