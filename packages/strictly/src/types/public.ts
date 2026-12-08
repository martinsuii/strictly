/**
 * All public `strictly` types, re-exported from one entry point.
 *
 * Import from `@martinsuii/strictly/types` when you only need the shapes (for
 * example in a shared protocol package) and want no runtime code at all.
 *
 * @packageDocumentation
 */

export type {
  Brand,
  SessionId,
  PrincipalId,
  StreamId,
  Milliseconds,
  Seconds,
  NonEmptyArray,
  JsonValue,
  JsonObject,
  StrictlyErrorCode,
  StrictlyError,
  Ok,
  Err,
  Result,
} from "./primitives.js";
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
} from "./primitives.js";

export type {
  ClockConfig,
  SequenceConfig,
  BucketConfig,
  RateConfig,
  PhysicsConfig,
  SuspicionConfig,
  SessionStoreConfig,
  StrictlyConfig,
  StrictlyConfigInput,
} from "./config.js";
export { defaultConfig, resolveConfig } from "./config.js";

export type {
  Severity,
  ViolationCode,
  EventType,
  StrictlyEventBase,
  RateExceededDetail,
  SequenceReplayDetail,
  SequenceOutOfWindowDetail,
  NonceReusedDetail,
  ClockSkewDetail,
  ClockSpeedAnomalyDetail,
  ClockFreezeDetail,
  ClockBackwardsDetail,
  InputJitterDetail,
  PhysicsViolationDetail,
  StateViolationDetail,
  ServerEvidenceDetail,
  HeartbeatMissedDetail,
  SuspicionRaisedDetail,
  VerdictEscalatedDetail,
  SessionEvictedDetail,
  SessionUnknownDetail,
  ConfigInvalidDetail,
  ListenerErrorDetail,
  RateExceededEvent,
  SequenceReplayEvent,
  SequenceOutOfWindowEvent,
  NonceReusedEvent,
  ClockSkewEvent,
  ClockSpeedAnomalyEvent,
  ClockFreezeEvent,
  ClockBackwardsEvent,
  InputJitterEvent,
  PhysicsViolationEvent,
  StateViolationEvent,
  ServerEvidenceEvent,
  HeartbeatMissedEvent,
  SuspicionRaisedEvent,
  VerdictEscalatedEvent,
  SessionEvictedEvent,
  SessionUnknownEvent,
  ConfigInvalidEvent,
  ListenerErrorEvent,
  StrictlyEvent,
  EventSink,
} from "./events.js";
export { isEventOfType } from "./events.js";

export type { Verdict, RejectReason, ValidationResult } from "./verdict.js";
export { VERDICT_ORDER, verdictRank, isStricter } from "./verdict.js";

export type {
  RuleContext,
  RulePass,
  RuleFail,
  RuleOutcome,
  Rule,
  RuleChainMode,
} from "./rules.js";
export { PASS, fail } from "./rules.js";

export type {
  SessionInit,
  ClockSnapshot,
  StreamSnapshot,
  RateSnapshot,
  EvidenceEntry,
  SessionSnapshot,
} from "./session.js";

export type {
  InboundEnvelope,
  TelemetrySignal,
  PhysicsModel,
  StrictlyEngineOptions,
  RecordSignalOptions,
  ServerEvidence,
  SessionPrincipal,
} from "./engine.js";

export type { Vec3, PhysicsFindingKind, PhysicsFinding } from "./physics.js";
