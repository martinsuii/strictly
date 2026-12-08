/**
 * Structured event model.
 *
 * Every detection the engine makes produces exactly one immutable
 * {@link StrictlyEvent}. Events are the *only* output channel: sinks, loggers,
 * metrics, and dashboards all consume the same discriminated union, so adding a
 * detection never requires a new API.
 *
 * @packageDocumentation
 */

import type { JsonObject, JsonValue, Milliseconds, SessionId } from "./primitives.js";
import type { Verdict } from "./verdict.js";

/**
 * Event severity, independent of suspicion weight.
 *
 * - `info` — lifecycle/telemetry, never actionable on its own.
 * - `notice` — worth recording, expected occasionally in normal play.
 * - `warn` — anomalous; corroborate before acting.
 * - `critical` — security-relevant; typically paired with a `kick` verdict.
 */
export type Severity = "info" | "notice" | "warn" | "critical";

/** Violation codes that carry suspicion weight. */
export type ViolationCode =
  | "rate_exceeded"
  | "sequence_replay"
  | "sequence_out_of_window"
  | "nonce_reused"
  | "clock_skew"
  | "clock_speed_anomaly"
  | "clock_freeze"
  | "clock_backwards"
  | "input_jitter"
  | "physics_violation"
  | "state_violation"
  | "server_evidence"
  | "heartbeat_missed";

/** All event types, including lifecycle and scoring events. */
export type EventType =
  | ViolationCode
  | "suspicion_raised"
  | "verdict_escalated"
  | "session_evicted"
  | "session_unknown"
  | "config_invalid"
  | "listener_error";

/** Fields present on every event, regardless of type. */
export interface StrictlyEventBase {
  /**
   * Monotonically increasing identifier within one engine instance. Useful for
   * deduplicating events across an at-least-once sink.
   */
  readonly id: string;
  /** Discriminant. */
  readonly type: EventType;
  /** Severity for routing/alerting. */
  readonly severity: Severity;
  /**
   * Where the evidence came from. `"server"` means the check ran entirely on
   * server-observed data and is safe to act on. `"client"` means the evidence
   * was reported by the client and is an untrusted hint only.
   */
  readonly source: "server" | "client";
  /** Session the event belongs to, or `null` for engine-level events. */
  readonly sessionId: SessionId | null;
  /** Server timestamp when the event was created. */
  readonly at: Milliseconds;
  /**
   * Stable machine-readable sub-code, e.g. `"physics.speed"` or
   * `"clock.speed_anomaly"`. Safe to use as a metrics label or i18n key.
   */
  readonly code: string;
  /** Suspicion weight contributed by this event (0 for non-violations). */
  readonly weight: number;
  /** Session suspicion score *after* this event was applied. */
  readonly suspicionAfter: number;
  /** Human-readable explanation. Never contains raw nonces or tokens. */
  readonly message: string;
}

/** Detail payload for `rate_exceeded`. */
export interface RateExceededDetail extends JsonObject {
  readonly action: string;
  readonly capacity: number;
  readonly refillPerSecond: number;
  readonly available: number;
  readonly requested: number;
  readonly retryAfterMs: number;
}

/** Detail payload for `sequence_replay`. */
export interface SequenceReplayDetail extends JsonObject {
  readonly stream: string;
  readonly seq: number;
  readonly watermark: number;
  readonly kind: "duplicate" | "backwards";
}

/** Detail payload for `sequence_out_of_window`. */
export interface SequenceOutOfWindowDetail extends JsonObject {
  readonly stream: string;
  readonly seq: number;
  readonly watermark: number;
  readonly windowBits: number;
}

/** Detail payload for `nonce_reused`. */
export interface NonceReusedDetail extends JsonObject {
  /** Truncated SHA-256 prefix; the raw nonce is never stored in events. */
  readonly nonceFingerprint: string;
  readonly ttlMs: number;
  readonly cacheSize: number;
}

/** Detail payload for `clock_skew`. */
export interface ClockSkewDetail extends JsonObject {
  readonly offsetMs: number;
  readonly rttMs: number | null;
  readonly maxSkewMs: number;
}

/** Detail payload for `clock_speed_anomaly`. */
export interface ClockSpeedAnomalyDetail extends JsonObject {
  readonly ratio: number;
  readonly tolerance: number;
  readonly samples: number;
  readonly windowSize: number;
}

/** Detail payload for `clock_freeze`. */
export interface ClockFreezeDetail extends JsonObject {
  readonly consecutive: number;
  readonly serverElapsedMs: number;
}

/** Detail payload for `clock_backwards`. */
export interface ClockBackwardsDetail extends JsonObject {
  readonly clientTs: number;
  readonly lastClientTs: number;
  readonly deltaMs: number;
}

/** Detail payload for `input_jitter`. */
export interface InputJitterDetail extends JsonObject {
  readonly jitterMs: number;
  readonly thresholdMs: number;
  readonly samples: number;
}

/** Detail payload for `physics_violation`. */
export interface PhysicsViolationDetail extends JsonObject {
  readonly kind: "dt" | "speed" | "acceleration" | "teleport" | "prediction";
  readonly observed: number;
  readonly limit: number;
  readonly dtMs: number;
}

/** Detail payload for `state_violation`. */
export interface StateViolationDetail extends JsonObject {
  readonly rule: string;
  readonly field?: string;
  readonly expected?: JsonValue;
  readonly actual?: JsonValue;
}

/** Detail payload for `server_evidence` (e.g. a mirage decoy hit). */
export interface ServerEvidenceDetail extends JsonObject {
  /** Host-supplied evidence code, e.g. `mirage.hit`. */
  readonly evidenceCode: string;
  /** Weight the host asked to add (before clamping). */
  readonly requestedWeight: number;
}

/** Detail payload for `heartbeat_missed`. */
export interface HeartbeatMissedDetail extends JsonObject {
  readonly consecutive: number;
  readonly deadlineMs: number;
}

/** Detail payload for `suspicion_raised`. */
export interface SuspicionRaisedDetail extends JsonObject {
  readonly score: number;
  readonly threshold: number;
  readonly verdict: Verdict;
  readonly cause: string;
}

/** Detail payload for `verdict_escalated`. */
export interface VerdictEscalatedDetail extends JsonObject {
  readonly from: Verdict;
  readonly to: Verdict;
  readonly score: number;
  readonly cause: string;
}

/** Detail payload for `session_evicted`. */
export interface SessionEvictedDetail extends JsonObject {
  readonly reason: "idle" | "capacity" | "closed" | "disposed";
  readonly ageMs: number;
}

/** Detail payload for `session_unknown`. */
export interface SessionUnknownDetail extends JsonObject {
  readonly operation: string;
}

/** Detail payload for `config_invalid`. */
export interface ConfigInvalidDetail extends JsonObject {
  readonly path: string;
  readonly issue: string;
}

/** Detail payload for `listener_error`. */
export interface ListenerErrorDetail extends JsonObject {
  readonly error: string;
}

/** Base narrowing helper: an event with a specific `type` and `detail`. */
interface TypedEvent<TType extends EventType, TDetail extends JsonObject>
  extends StrictlyEventBase {
  readonly type: TType;
  readonly detail: TDetail;
}

/** A rate bucket was exhausted. */
export type RateExceededEvent = TypedEvent<"rate_exceeded", RateExceededDetail>;
/** A duplicate or backwards sequence number was observed. */
export type SequenceReplayEvent = TypedEvent<"sequence_replay", SequenceReplayDetail>;
/** A sequence number fell outside the replay window. */
export type SequenceOutOfWindowEvent = TypedEvent<
  "sequence_out_of_window",
  SequenceOutOfWindowDetail
>;
/** A previously seen nonce was presented again. */
export type NonceReusedEvent = TypedEvent<"nonce_reused", NonceReusedDetail>;
/** Client clock offset exceeds the configured tolerance. */
export type ClockSkewEvent = TypedEvent<"clock_skew", ClockSkewDetail>;
/** Client clock rate is outside the tolerated band (speed-hack signal). */
export type ClockSpeedAnomalyEvent = TypedEvent<"clock_speed_anomaly", ClockSpeedAnomalyDetail>;
/** Client timestamps stopped advancing while server time moved on. */
export type ClockFreezeEvent = TypedEvent<"clock_freeze", ClockFreezeDetail>;
/** Client clock moved backwards. */
export type ClockBackwardsEvent = TypedEvent<"clock_backwards", ClockBackwardsDetail>;
/** Timestamp cadence looks synthetic or bursty. */
export type InputJitterEvent = TypedEvent<"input_jitter", InputJitterDetail>;
/** Movement/physics plausibility check failed. */
export type PhysicsViolationEvent = TypedEvent<"physics_violation", PhysicsViolationDetail>;
/** An application rule rejected the proposed state. */
export type StateViolationEvent = TypedEvent<"state_violation", StateViolationDetail>;
/** Server-observed evidence reported by a host module (e.g. mirage decoys). */
export type ServerEvidenceEvent = TypedEvent<"server_evidence", ServerEvidenceDetail>;
/** A heartbeat/pong deadline elapsed. */
export type HeartbeatMissedEvent = TypedEvent<"heartbeat_missed", HeartbeatMissedDetail>;
/** Suspicion crossed a reporting threshold. */
export type SuspicionRaisedEvent = TypedEvent<"suspicion_raised", SuspicionRaisedDetail>;
/** The effective verdict changed to something stricter. */
export type VerdictEscalatedEvent = TypedEvent<"verdict_escalated", VerdictEscalatedDetail>;
/** A session left the store. */
export type SessionEvictedEvent = TypedEvent<"session_evicted", SessionEvictedDetail>;
/** An operation referenced a session that does not exist. */
export type SessionUnknownEvent = TypedEvent<"session_unknown", SessionUnknownDetail>;
/** A configuration value was rejected at runtime. */
export type ConfigInvalidEvent = TypedEvent<"config_invalid", ConfigInvalidDetail>;
/** An event sink threw; the error was contained. */
export type ListenerErrorEvent = TypedEvent<"listener_error", ListenerErrorDetail>;

/**
 * The complete event union. Narrow on `event.type` to get a typed `detail`.
 *
 * @example
 * ```ts
 * engine.on((event) => {
 *   if (event.type === "clock_speed_anomaly") {
 *     metrics.observe("speed_ratio", event.detail.ratio);
 *   }
 * });
 * ```
 */
export type StrictlyEvent =
  | RateExceededEvent
  | SequenceReplayEvent
  | SequenceOutOfWindowEvent
  | NonceReusedEvent
  | ClockSkewEvent
  | ClockSpeedAnomalyEvent
  | ClockFreezeEvent
  | ClockBackwardsEvent
  | InputJitterEvent
  | PhysicsViolationEvent
  | StateViolationEvent
  | ServerEvidenceEvent
  | HeartbeatMissedEvent
  | SuspicionRaisedEvent
  | VerdictEscalatedEvent
  | SessionEvictedEvent
  | SessionUnknownEvent
  | ConfigInvalidEvent
  | ListenerErrorEvent;

/** Receives every event the engine produces. Must not throw (throws are contained). */
export type EventSink = (event: StrictlyEvent) => void;

/** Narrow an event by its type. */
export const isEventOfType = <T extends StrictlyEvent["type"]>(
  event: StrictlyEvent,
  type: T,
): event is Extract<StrictlyEvent, { type: T }> => event.type === type;
