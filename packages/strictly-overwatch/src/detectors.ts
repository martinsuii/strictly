/**
 * Detection rules.
 *
 * Every detector is a pure function of `(recent, baseline, config)` and returns
 * zero or more {@link OverwatchSignal}s. Detectors never throw: malformed samples
 * are filtered before they get here.
 *
 * The shared philosophy: a signal must be **explainable** (all numbers are in
 * `detail`) and **incremental** (weights add up, then decay per match).
 *
 * @packageDocumentation
 */

import { clamp, mean, median, round4, stddev } from "./stats.js";
import type {
  MatchOutcome,
  MatchSample,
  OverwatchBaseline,
  OverwatchConfig,
  OverwatchSignal,
} from "./types.js";

/** Split a bounded history into the recent window and the earlier baseline. */
export const splitHistory = (
  samples: readonly MatchSample[],
  recentWindow: number,
): { recent: MatchSample[]; baseline: MatchSample[] } => {
  const split = Math.max(0, samples.length - recentWindow);
  return {
    baseline: samples.slice(0, split),
    recent: samples.slice(split),
  };
};

/** Count outcomes, ignoring draws/unknown for the win-rate denominator. */
const winRateOf = (samples: readonly MatchSample[]): number => {
  let wins = 0;
  let decided = 0;
  for (const sample of samples) {
    const outcome: MatchOutcome = sample.outcome ?? "unknown";
    if (outcome === "win") {
      wins += 1;
      decided += 1;
    } else if (outcome === "loss") {
      decided += 1;
    }
  }
  return decided === 0 ? 0 : wins / decided;
};

/**
 * Learn a baseline from the older part of a player's history.
 *
 * Only metrics present in `config.metricThresholds` are summarised, so history
 * stays cheap even if the host sends a large metric bag.
 */
export const computeBaseline = (
  samples: readonly MatchSample[],
  config: OverwatchConfig,
): OverwatchBaseline => {
  const performances = samples
    .map((sample) => sample.performance)
    .filter((value) => Number.isFinite(value));

  const metricMedians: Record<string, number> = {};
  for (const key of Object.keys(config.metricThresholds)) {
    const values: number[] = [];
    for (const sample of samples) {
      const value = sample.metrics?.[key];
      if (typeof value === "number" && Number.isFinite(value)) values.push(value);
    }
    if (values.length > 0) metricMedians[key] = median(values);
  }

  return {
    samples: performances.length,
    median: median(performances),
    mad: medianAbsoluteDeviationOf(performances),
    mean: mean(performances),
    stddev: stddev(performances),
    winRate: winRateOf(samples),
    metricMedians,
  };
};

/** Local copy so the public stats helper stays generic. */
const medianAbsoluteDeviationOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const pivot = median(values);
  return median(values.map((value) => Math.abs(value - pivot)));
};

/**
 * Run every detector.
 *
 * @param recent - The last `recentWindow` matches ("now").
 * @param baseline - The matches before that ("who they used to be").
 * @param config - Resolved configuration.
 */
export const detectSignals = (
  recent: readonly MatchSample[],
  baseline: readonly MatchSample[],
  config: OverwatchConfig,
): readonly OverwatchSignal[] => {
  if (recent.length === 0 || baseline.length < config.minBaselineSamples) return EMPTY;

  const baselineStats = computeBaseline(baseline, config);
  if (baselineStats.samples < config.minBaselineSamples) return EMPTY;

  const signals: OverwatchSignal[] = [];
  const recentPerformances = recent
    .map((sample) => sample.performance)
    .filter((value) => Number.isFinite(value));
  if (recentPerformances.length === 0) return EMPTY;

  const recentMean = mean(recentPerformances);
  const sigma = Math.max(baselineStats.mad * 1.4826, 1);
  const z = (recentMean - baselineStats.median) / sigma;
  const relativeJump =
    (recentMean - baselineStats.median) / Math.max(Math.abs(baselineStats.median), 1);

  if (z >= config.skillJumpZ && relativeJump >= config.minRelativeJump) {
    const weight = clamp(
      config.skillJumpWeight * (z / config.skillJumpZ),
      config.skillJumpWeight,
      config.skillJumpCap,
    );
    signals.push({
      code: "overwatch.skill_jump",
      weight,
      confidence: clamp((z - config.skillJumpZ) / Math.max(config.skillJumpZ, 1), 0, 1),
      message: "Recent performance is far above this player's established baseline",
      detail: {
        recentMean: round4(recentMean),
        baselineMedian: round4(baselineStats.median),
        baselineMad: round4(baselineStats.mad),
        sigma: round4(sigma),
        z: round4(z),
        relativeJump: round4(relativeJump),
        recentMatches: recent.length,
        baselineSamples: baselineStats.samples,
      },
    });
  }

  const allRecentWins =
    recent.length >= config.recentWindow &&
    recent.every((sample) => sample.outcome === "win");
  if (allRecentWins && baselineStats.winRate <= config.winRateFloor) {
    signals.push({
      code: "overwatch.win_streak",
      weight: config.winStreakWeight,
      confidence: clamp(1 - baselineStats.winRate, 0, 1),
      message: "Unbroken recent win streak against a losing baseline",
      detail: {
        streak: recent.length,
        baselineWinRate: round4(baselineStats.winRate),
        baselineSamples: baselineStats.samples,
      },
    });
  }

  let wins = 0;
  let losses = 0;
  for (const sample of baseline) {
    if (sample.outcome === "win") wins += 1;
    else if (sample.outcome === "loss") losses += 1;
  }
  for (const sample of recent) {
    if (sample.outcome === "win") wins += 1;
    else if (sample.outcome === "loss") losses += 1;
  }
  if (losses === 0 && wins >= config.unbeatenMatches) {
    signals.push({
      code: "overwatch.unbeaten",
      weight: config.unbeatenWeight,
      confidence: clamp(wins / config.unbeatenMatches - 0.5, 0, 1),
      message: "Player has not lost a single retained match",
      detail: { wins, losses, matches: baseline.length + recent.length },
    });
  }

  const recentCv =
    recentPerformances.length >= 3
      ? stddev(recentPerformances) / Math.max(Math.abs(recentMean), 1e-6)
      : Number.POSITIVE_INFINITY;
  // A linear ramp is "low variance" too, so exclude strictly increasing windows:
  // steady improvement is not the same thing as machine-like repetition.
  let strictlyIncreasing = true;
  for (let i = 1; i < recentPerformances.length; i += 1) {
    if ((recentPerformances[i] ?? 0) <= (recentPerformances[i - 1] ?? 0)) {
      strictlyIncreasing = false;
      break;
    }
  }
  if (
    !strictlyIncreasing &&
    recentCv < config.consistencyCv &&
    recentMean > baselineStats.median * (1 + config.minRelativeJump)
  ) {
    signals.push({
      code: "overwatch.too_consistent",
      weight: config.consistencyWeight,
      confidence: clamp(1 - recentCv / Math.max(config.consistencyCv, 1e-6), 0, 1),
      message: "Recent performance is both elevated and unnaturally consistent",
      detail: {
        coefficientOfVariation: round4(recentCv),
        recentMean: round4(recentMean),
        baselineMedian: round4(baselineStats.median),
      },
    });
  }

  for (const [key, threshold] of Object.entries(config.metricThresholds)) {
    const recentValues: number[] = [];
    for (const sample of recent) {
      const value = sample.metrics?.[key];
      if (typeof value === "number" && Number.isFinite(value)) recentValues.push(value);
    }
    const baselineMedian = baselineStats.metricMedians[key];
    if (recentValues.length === 0 || baselineMedian === undefined) continue;

    const recentMetricMean = mean(recentValues);
    if (recentMetricMean >= threshold.min && baselineMedian <= threshold.baselineMax) {
      signals.push({
        code: "overwatch.peak_metric",
        weight: threshold.weight ?? 2,
        confidence: clamp(
          (recentMetricMean - baselineMedian) / Math.max(Math.abs(threshold.min - baselineMedian), 1e-6),
          0,
          1,
        ),
        message: `Metric '${key}' jumped far above this player's baseline`,
        detail: {
          metric: key,
          recentMean: round4(recentMetricMean),
          baselineMedian: round4(baselineMedian),
          min: threshold.min,
          baselineMax: threshold.baselineMax,
        },
      });
    }
  }

  if (signals.length > config.maxSignals) {
    return signals
      .slice()
      .sort((a, b) => b.weight - a.weight)
      .slice(0, config.maxSignals);
  }
  return signals;
};

/** Shared empty result. */
const EMPTY: readonly OverwatchSignal[] = Object.freeze([]);
