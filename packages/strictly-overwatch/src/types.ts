/**
 * Public types for `strictly-overwatch`.
 *
 * Overwatch is the **behavioural** companion to the core engine. It consumes
 * results the host already trusts (scores, outcomes, per-match metrics), learns
 * each player's baseline, and emits an advisory signal when recent play is
 * statistically implausible for that player.
 *
 * It never bans, never closes sockets, and never mutates authoritative state.
 * The signal is handed to the host, which decides what to do.
 *
 * @packageDocumentation
 */

import type { JsonObject, Milliseconds } from "@martinsuii/strictly";

/** Match result as reported by the authoritative game server. */
export type MatchOutcome = "win" | "loss" | "draw" | "unknown";

/**
 * One finished match for one player.
 *
 * `performance` is the primary signal: a stable, comparable measure of how well
 * the player did. Any consistent scale works (0–100 is convenient).
 */
export interface MatchSample {
  /** Match end time. Defaults to the overwatch clock at `recordMatch()` time. */
  readonly at?: Milliseconds;
  /** Result of the match. */
  readonly outcome?: MatchOutcome;
  /** Composite performance score for this match. */
  readonly performance: number;
  /** Additional per-match metrics, e.g. `{ accuracy: 0.41, kd: 2.1 }`. */
  readonly metrics?: Readonly<Record<string, number>>;
  /** Opaque host data (map, mode, opponent rating). Not interpreted. */
  readonly metadata?: JsonObject;
}

/** Machine-readable signal codes. */
export type OverwatchSignalCode =
  | "overwatch.skill_jump"
  | "overwatch.win_streak"
  | "overwatch.unbeaten"
  | "overwatch.peak_metric"
  | "overwatch.too_consistent";

/** One statistical anomaly. */
export interface OverwatchSignal {
  /** Stable code, e.g. `"overwatch.skill_jump"`. */
  readonly code: OverwatchSignalCode;
  /** Risk contribution (0 = informational). */
  readonly weight: number;
  /** Heuristic confidence in `[0, 1]`. Never a probability. */
  readonly confidence: number;
  /** Human-readable explanation. */
  readonly message: string;
  /** Structured evidence for logs and dashboards. */
  readonly detail: JsonObject;
}

/** Composite advisory level. `flag` is the strongest overwatch produces. */
export type OverwatchVerdict = "normal" | "watch" | "review" | "flag";

/** Player baseline learned from the older part of their match history. */
export interface OverwatchBaseline {
  readonly samples: number;
  readonly median: number;
  /** Median absolute deviation (raw, not scaled). */
  readonly mad: number;
  readonly mean: number;
  readonly stddev: number;
  /** Baseline win rate in `[0, 1]`, or `0` when no outcomes were supplied. */
  readonly winRate: number;
  /** Median of each configured metric in the baseline. */
  readonly metricMedians: Readonly<Record<string, number>>;
}

/** Result of one `recordMatch()` or `assess()` call. */
export interface OverwatchAssessment {
  readonly playerId: string;
  readonly at: Milliseconds;
  readonly verdict: OverwatchVerdict;
  readonly risk: number;
  readonly signals: readonly OverwatchSignal[];
  readonly baseline: OverwatchBaseline;
  /** Matches in the recent window (the "now" side of the comparison). */
  readonly recentMatches: number;
  /** Total matches retained for this player. */
  readonly samples: number;
  /** `true` when a signal was already emitted and overwatch is holding. */
  readonly latched: boolean;
}

/** Event types emitted by the monitor. */
export type OverwatchEventType =
  | "overwatch.signal"
  | "overwatch.assessment"
  | "overwatch.reset"
  | "overwatch.acknowledged";

/**
 * Advisory event. `type: "overwatch.signal"` is the one hosts act on.
 *
 * `source: "server"` means the *inputs* are trusted match results, but the
 * inference is statistical. Treat it as a reason to look, not proof of cheating.
 */
export interface OverwatchEvent {
  readonly type: OverwatchEventType;
  readonly at: Milliseconds;
  readonly playerId: string;
  readonly verdict: OverwatchVerdict;
  readonly risk: number;
  readonly code: string;
  readonly message: string;
  readonly severity: "info" | "notice" | "warn" | "critical";
  readonly source: "server";
  readonly advisory: true;
  readonly signals: readonly OverwatchSignal[];
  readonly detail: JsonObject;
}

/** Receiver for {@link OverwatchEvent}s. Must not throw. */
export type OverwatchEventSink = (event: OverwatchEvent) => void;

/** Per-metric "too good" threshold. */
export interface MetricThreshold {
  /** Recent mean must be at least this high to fire. */
  readonly min: number;
  /** Baseline median must be at most this to fire (the "sudden" part). */
  readonly baselineMax: number;
  /** Risk weight for this metric. @default 2 */
  readonly weight?: number;
}

/** Tunable configuration. */
export interface OverwatchConfig {
  /** Matches retained per player. @default 50 */
  readonly historySize: number;
  /** Matches in the "now" window compared against the baseline. @default 5 */
  readonly recentWindow: number;
  /** Baseline matches required before any detection runs. @default 8 */
  readonly minBaselineSamples: number;

  /** Robust z-score required for a skill jump. @default 3.5 */
  readonly skillJumpZ: number;
  /** Minimum relative increase over baseline median. @default 0.35 */
  readonly minRelativeJump: number;
  /** Base weight of a skill jump. @default 3 */
  readonly skillJumpWeight: number;
  /** Maximum weight a single skill jump may add. @default 6 */
  readonly skillJumpCap: number;

  /** Baseline win rate at or below this makes a perfect recent streak suspicious. @default 0.75 */
  readonly winRateFloor: number;
  /** Weight for a perfect recent win streak. @default 3 */
  readonly winStreakWeight: number;

  /** Matches without a loss before `overwatch.unbeaten` can fire. @default 12 */
  readonly unbeatenMatches: number;
  /** Weight for an unbeaten history. @default 2 */
  readonly unbeatenWeight: number;

  /** Metrics to watch for "too good" outliers. */
  readonly metricThresholds: Readonly<Record<string, MetricThreshold>>;
  /** Recent coefficient of variation below which play looks machine-consistent. @default 0.06 */
  readonly consistencyCv: number;
  /** Weight for suspiciously consistent play. @default 2 */
  readonly consistencyWeight: number;

  /** Risk retained per new match (`0.8` = 20 % decay per match). @default 0.8 */
  readonly riskDecayPerMatch: number;
  /** Risk thresholds. @default { watch: 1.5, review: 4.5, flag: 9 } */
  readonly thresholds: Readonly<Record<"watch" | "review" | "flag", number>>;
  /** Emit `overwatch.signal` at or above this verdict. @default "review" */
  readonly signalAt: OverwatchVerdict;
  /** Emit the signal once, then hold until `acknowledge()`/`reset()`. @default true */
  readonly emitOnce: boolean;
  /** Hold duration after emitting (`0` = until acknowledged). @default 0 */
  readonly latchMs: number;
  /** Emit an assessment event whenever the verdict changes. @default true */
  readonly emitAssessments: boolean;
  /** Maximum signals per assessment. @default 8 */
  readonly maxSignals: number;
  /** Forward signals into the core engine as untrusted telemetry. @default true */
  readonly forwardToEngine: boolean;
}

/** Default configuration: deliberately quiet for players who are simply improving. */
export const defaultOverwatchConfig: OverwatchConfig = Object.freeze({
  historySize: 50,
  recentWindow: 5,
  minBaselineSamples: 8,

  skillJumpZ: 3.5,
  minRelativeJump: 0.35,
  skillJumpWeight: 3,
  skillJumpCap: 6,

  winRateFloor: 0.75,
  winStreakWeight: 3,

  unbeatenMatches: 12,
  unbeatenWeight: 2,

  metricThresholds: Object.freeze({}),
  consistencyCv: 0.06,
  consistencyWeight: 2,

  riskDecayPerMatch: 0.8,
  thresholds: Object.freeze({ watch: 1.5, review: 4.5, flag: 9 }),
  signalAt: "review",
  emitOnce: true,
  latchMs: 0,
  emitAssessments: true,
  maxSignals: 8,
  forwardToEngine: true,
});

/** Ordered verdict ladder. */
export const OVERWATCH_VERDICTS = Object.freeze([
  "normal",
  "watch",
  "review",
  "flag",
] as const satisfies readonly OverwatchVerdict[]);

/** Rank of an overwatch verdict (higher = stronger). */
export const overwatchRank = (verdict: OverwatchVerdict): number =>
  OVERWATCH_VERDICTS.indexOf(verdict);

/** Clamp a possibly-invalid number into a range. */
const clampNumber = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;

/** Merge partial config over the defaults, clamping every numeric field. */
export const resolveOverwatchConfig = (
  input: Partial<OverwatchConfig> = {},
): OverwatchConfig => {
  const merged = { ...defaultOverwatchConfig, ...input };
  const metricThresholds: Record<string, MetricThreshold> = {};
  for (const [key, threshold] of Object.entries(merged.metricThresholds)) {
    metricThresholds[key] = Object.freeze({
      min: threshold.min,
      baselineMax: threshold.baselineMax,
      weight: Math.max(0, threshold.weight ?? 2),
    });
  }

  return Object.freeze({
    ...merged,
    historySize: Math.round(clampNumber(merged.historySize, 8, 10_000)),
    recentWindow: Math.round(clampNumber(merged.recentWindow, 2, 100)),
    minBaselineSamples: Math.round(clampNumber(merged.minBaselineSamples, 2, 10_000)),
    skillJumpZ: Math.max(0.5, merged.skillJumpZ),
    minRelativeJump: Math.max(0, merged.minRelativeJump),
    skillJumpWeight: Math.max(0, merged.skillJumpWeight),
    skillJumpCap: Math.max(0, merged.skillJumpCap),
    winRateFloor: clampNumber(merged.winRateFloor, 0, 1),
    winStreakWeight: Math.max(0, merged.winStreakWeight),
    unbeatenMatches: Math.round(clampNumber(merged.unbeatenMatches, 1, 10_000)),
    unbeatenWeight: Math.max(0, merged.unbeatenWeight),
    metricThresholds: Object.freeze(metricThresholds),
    consistencyCv: Math.max(0, merged.consistencyCv),
    consistencyWeight: Math.max(0, merged.consistencyWeight),
    riskDecayPerMatch: clampNumber(merged.riskDecayPerMatch, 0, 1),
    thresholds: Object.freeze({
      watch: Math.max(0, merged.thresholds.watch),
      review: Math.max(0, merged.thresholds.review),
      flag: Math.max(0, merged.thresholds.flag),
    }),
    latchMs: Math.max(0, merged.latchMs),
    maxSignals: Math.round(clampNumber(merged.maxSignals, 1, 64)),
  });
};
