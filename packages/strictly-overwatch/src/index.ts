/**
 * `@martinsuii/strictly-overwatch` — behavioural anomaly detection.
 *
 * Learns each player's performance baseline from trusted match results and emits
 * an advisory signal when recent play is statistically implausible for them.
 * Signals are also forwarded into the core `StrictlyEngine` as untrusted
 * telemetry. Overwatch never bans: the host decides.
 *
 * @example
 * ```ts
 * import { StrictlyEngine } from "@martinsuii/strictly";
 * import { OverwatchMonitor } from "@martinsuii/strictly-overwatch";
 *
 * const engine = new StrictlyEngine<PlayerState>({ physics: { positionOf: (s) => s } });
 * const overwatch = new OverwatchMonitor({
 *   engine,
 *   sessionFor: (playerId) => sessionByPlayer.get(playerId) ?? null,
 * });
 *
 * overwatch.on((event) => {
 *   if (event.type === "overwatch.signal") moderation.escalate(event.playerId, event);
 * });
 *
 * overwatch.recordMatch(playerId, { outcome: "win", performance: 93 });
 * ```
 *
 * @packageDocumentation
 */

export {
  defaultOverwatchConfig,
  resolveOverwatchConfig,
  OVERWATCH_VERDICTS,
  overwatchRank,
} from "./types.js";

export type {
  MatchOutcome,
  MatchSample,
  MetricThreshold,
  OverwatchAssessment,
  OverwatchBaseline,
  OverwatchConfig,
  OverwatchEvent,
  OverwatchEventSink,
  OverwatchEventType,
  OverwatchSignal,
  OverwatchSignalCode,
  OverwatchVerdict,
} from "./types.js";

export { computeBaseline, detectSignals, splitHistory } from "./detectors.js";

export {
  OverwatchMonitor,
  attachOverwatch,
} from "./monitor.js";
export type {
  OverwatchAttachOptions,
  OverwatchEngineHost,
  OverwatchMonitorOptions,
} from "./monitor.js";

export {
  clamp,
  mean,
  median,
  medianAbsoluteDeviation,
  robustSigma,
  round4,
  stddev,
} from "./stats.js";
