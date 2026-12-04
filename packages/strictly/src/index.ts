/**
 * `strictly` — authoritative server-side anti-cheat engine.
 *
 * Composable guards (clock, sequence/replay, nonce, rate, physics, state) feed a
 * decaying suspicion score that produces structured events and actionable
 * verdicts. No I/O, no timers on the hot path, zero runtime dependencies.
 *
 * Everything is also available from focused subpath exports
 * (`@martinsuii/strictly/clock`, `/sequence`, `/rate`, `/physics`, `/state`,
 * `/suspicion`, `/sessions`, `/events`, `/engine`) so hosts can import one guard
 * without pulling in the rest.
 *
 * @example
 * ```ts
 * import { StrictlyEngine } from "@martinsuii/strictly";
 *
 * const engine = new StrictlyEngine();
 * const id = engine.createSession();
 * engine.on((event) => console.log(event.type, event.code, event.detail));
 *
 * const result = engine.ingest(id, { type: "move", seq: 1, clientTs: 0 });
 * ```
 *
 * @packageDocumentation
 */

export { StrictlyEngine } from "./engine.js";
export type { EngineOptions } from "./engine.js";

export { ClockGuard } from "./clock.js";
export type {
  ClockFinding,
  ClockFindingKind,
  ClockSampleResult,
} from "./clock.js";

export { SequenceGuard, NonceCache, nonceFingerprint } from "./sequence.js";
export type {
  SequenceStatus,
  SequenceCheckResult,
  NonceClaim,
} from "./sequence.js";

export { TokenBucket, RateGuard, throttleUntil } from "./rate.js";
export type { BucketDecision, RateDecision } from "./rate.js";

export { PhysicsGuard } from "./physics.js";

export {
  StateGuard,
  boundsRule,
  maxDeltaRule,
  monotonicFieldRule,
  forbiddenTransitionRule,
  cooldownRule,
} from "./state.js";

export { SuspicionScorer } from "./suspicion.js";
export type { SuspicionUpdate, SuspicionSnapshot } from "./suspicion.js";

export { SessionStore } from "./sessions.js";
export type {
  EvictionReason,
  EvictionListener,
  SessionStoreOptions,
  CreateResult,
} from "./sessions.js";

export { EventBus } from "./events.js";
export type { OverflowPolicy, EventBusOptions } from "./events.js";

export {
  defaultConfig,
  resolveConfig,
} from "./types/config.js";

export {
  asSessionId,
  asPrincipalId,
  asStreamId,
  ms,
  sec,
  secondsToMs,
  msToSeconds,
  ok,
  err,
  isOk,
  isErr,
  unwrapOr,
  clamp,
  isFiniteNumber,
  distance3,
} from "./types/primitives.js";

export { PASS, fail } from "./types/rules.js";
export { VERDICT_ORDER, verdictRank, isStricter } from "./types/verdict.js";
export { isEventOfType } from "./types/events.js";

export type * from "./types/public.js";
