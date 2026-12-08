/**
 * Public engine surface: envelopes, options, and the listener contract.
 *
 * @packageDocumentation
 */

import type { JsonObject, Milliseconds, PrincipalId, SessionId } from "./primitives.js";
import type { StrictlyConfigInput } from "./config.js";
import type { EventSink } from "./events.js";
import type { Rule } from "./rules.js";
import type { SessionInit } from "./session.js";
import type { Vec3 } from "../physics.js";

/**
 * One inbound message to validate.
 *
 * Every field except `type` is optional: an envelope with only `type` is a valid
 * (if uninformative) heartbeat, while a movement envelope typically carries
 * `seq`, `clientTs`, `nonce`, `dtMs`, and `state`.
 *
 * @typeParam TState - Authoritative per-session state shape.
 */
export interface InboundEnvelope<TState> {
  /**
   * Action class used for rate limiting and telemetry, e.g. `"move"`,
   * `"chat"`, `"action"`. Unknown classes fall back to the default bucket.
   */
  readonly type: string;
  /** Logical sequence stream. Defaults to `"default"`. */
  readonly stream?: string;
  /** Monotonic per-stream sequence number. */
  readonly seq?: number;
  /** Single-use nonce for replay protection. */
  readonly nonce?: string;
  /** Client-reported send timestamp (same epoch/clock as previous samples). */
  readonly clientTs?: number;
  /** Client-reported tick delta since the previous envelope, in milliseconds. */
  readonly dtMs?: number;
  /** Size of the original wire frame, charged to the byte bucket when set. */
  readonly bytes?: number;
  /** Proposed authoritative state for this envelope. */
  readonly state?: TState;
  /** Server-side prediction to diff against `state` (reconciliation). */
  readonly predicted?: Vec3;
  /** Free-form application payload; not interpreted by the engine. */
  readonly payload?: JsonObject;
}

/**
 * An out-of-band signal (usually forwarded from `strictly-client` telemetry).
 *
 * Signals are *untrusted hints*: they add suspicion but never directly cause a
 * `kick`. The engine records them, decays them, and lets corroborating
 * server-side violations decide.
 */
export interface TelemetrySignal {
  /** Signal code, e.g. `"visibility.hidden"` or `"input.synthetic"`. */
  readonly code: string;
  /** Weight override; defaults to the `input_jitter` weight. */
  readonly weight?: number;
  /** Structured evidence. */
  readonly detail?: JsonObject;
  /** Severity override; defaults to `notice`. */
  readonly severity?: "info" | "notice" | "warn";
}

/** Extracts a world position from host state so physics checks can run. */
export interface PhysicsModel<TState> {
  /** Return the entity's authoritative position for `state`. */
  positionOf(state: Readonly<TState>): Vec3;
}

/** Construction options for {@link StrictlyEngine}. */
export interface StrictlyEngineOptions<TState> {
  /** Partial overrides merged over {@link defaultConfig}. */
  readonly config?: StrictlyConfigInput;
  /**
   * Monotonic clock in milliseconds. Defaults to `performance.now()` when
   * available, else `Date.now()`. Inject a fake clock in tests.
   */
  readonly now?: () => number;
  /** Initial event sink. More sinks can be added with `engine.on()`. */
  readonly sink?: EventSink;
  /** Additional authoritative state rules, appended to the built-in set. */
  readonly rules?: readonly Rule<TState>[];
  /** Required to run physics validation and reconciliation. */
  readonly physics?: PhysicsModel<TState>;
  /**
   * Start an `unref()`'d interval that evicts idle sessions. Defaults to
   * `false`; enable when the host has no natural tick to drive `sweep()`.
   */
  readonly autoSweep?: boolean;
}

/** Payload for {@link StrictlyEngine.recordSignal}. */
export interface RecordSignalOptions {
  /** Session the signal belongs to. */
  readonly sessionId: SessionId;
  /** Untrusted signal from the client. */
  readonly signal: TelemetrySignal;
  /** Server timestamp override (defaults to the engine clock). */
  readonly at?: Milliseconds;
}

/**
 * Server-observed evidence reported by a host module (e.g. a mirage decoy hit).
 *
 * Unlike {@link TelemetrySignal}, this is trusted: it is produced by server-side
 * logic, so it carries `source: "server"` and is not clamped below `kick`.
 * It still never closes a socket or bans anyone — the host decides.
 */
export interface ServerEvidence {
  /** Stable evidence code, e.g. `"mirage.hit"`. */
  readonly code: string;
  /** Suspicion points to add (clamped to `suspicion.maxScore`). */
  readonly weight: number;
  /** Severity for routing; defaults to `"warn"`. */
  readonly severity?: "info" | "notice" | "warn" | "critical";
  /** Structured evidence merged into the event detail. */
  readonly detail?: JsonObject;
  /** Human-readable explanation. */
  readonly message?: string;
}

/** Convenience alias for the principal carried by a session snapshot. */
export type SessionPrincipal = PrincipalId;
