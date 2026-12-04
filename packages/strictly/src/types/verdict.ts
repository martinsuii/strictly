/**
 * Verdicts and the per-message validation result.
 *
 * A {@link ValidationResult} is a pure value: it describes what the server
 * should do with one inbound envelope and carries the evidence that led there.
 * The engine performs no I/O while producing it.
 *
 * @packageDocumentation
 */

import type { Milliseconds, SessionId } from "./primitives.js";
import type { StrictlyEvent } from "./events.js";

/**
 * Actionable outcome for one envelope, ordered from most permissive to most
 * restrictive.
 *
 * - `allow` — accept and apply.
 * - `warn` — accept, but flag the session for telemetry/dashboards.
 * - `throttle` — accept (or drop) and apply local rate limiting until
 *   `throttledUntil`.
 * - `review` — accept for now, escalate to human/offline review; do not
 *   auto-punish on client-side evidence alone.
 * - `kick` — close the session. Reserved for authoritative server-side
 *   violations (physics/state/clock), never for client telemetry hints.
 */
export type Verdict = "allow" | "warn" | "throttle" | "review" | "kick";

/** Ascending strictness, useful for comparisons and escalation checks. */
export const VERDICT_ORDER = Object.freeze([
  "allow",
  "warn",
  "throttle",
  "review",
  "kick",
] as const satisfies readonly Verdict[]);

/** Numeric rank of a verdict (higher = stricter). */
export const verdictRank = (verdict: Verdict): number => VERDICT_ORDER.indexOf(verdict);

/** `true` when `a` is stricter than `b`. */
export const isStricter = (a: Verdict, b: Verdict): boolean => verdictRank(a) > verdictRank(b);

/** Why an envelope was not accepted. */
export type RejectReason =
  | "unknown_session"
  | "malformed_envelope"
  | "rate_limited"
  | "replay"
  | "clock_anomaly"
  | "physics_violation"
  | "state_violation"
  | "kicked";

/**
 * Result of {@link StrictlyEngine.ingest}.
 *
 * `accepted` is the single boolean hosts should branch on; `verdict` and
 * `violations` explain it, and `score` is the decayed suspicion at that moment.
 */
export interface ValidationResult<TState = unknown> {
  /** Whether the envelope may be applied to authoritative state. */
  readonly accepted: boolean;
  /** Effective verdict after this envelope. */
  readonly verdict: Verdict;
  /** Decayed suspicion score after this envelope. */
  readonly score: number;
  /** Session the envelope was validated against. */
  readonly sessionId: SessionId;
  /** Events produced while validating this envelope, oldest first. */
  readonly violations: readonly StrictlyEvent[];
  /** New authoritative state, present only when the envelope carried one and was accepted. */
  readonly state: TState | null;
  /** Set only when the caller should back off until this server timestamp. */
  readonly throttledUntil?: Milliseconds;
  /** Machine-readable rejection reason; `null` when accepted. */
  readonly reason: RejectReason | null;
  /** Server timestamp used for this validation. */
  readonly at: Milliseconds;
}
