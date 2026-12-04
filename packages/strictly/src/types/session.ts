/**
 * Session lifecycle types.
 *
 * `strictly` keeps all per-session state in a single `Map<SessionId, …>` for
 * O(1) access, and exposes a read-only {@link SessionSnapshot} for diagnostics
 * and admin tooling. Snapshots are plain data (no methods, no live references)
 * so they can be serialised straight into a log line.
 *
 * @packageDocumentation
 */

import type { JsonObject, Milliseconds, PrincipalId, SessionId } from "./primitives.js";
import type { Verdict } from "./verdict.js";

/** Options accepted by {@link StrictlyEngine.createSession}. */
export interface SessionInit<TState> {
  /** Initial authoritative state. Omit for sessions that start empty. */
  readonly state?: TState;
  /** Authenticated principal, when the host has one. Useful in events/logs. */
  readonly principalId?: PrincipalId;
  /** Free-form host metadata (region, game mode, ...). Not used by detection. */
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Snapshot of the clock guard for one session. */
export interface ClockSnapshot {
  /** EWMA of the client/server elapsed-time ratio (1 = real time). */
  readonly ratio: number;
  /** EWMA of the RTT-corrected clock offset in milliseconds. */
  readonly offsetMs: number;
  /** Number of timestamp samples observed. */
  readonly samples: number;
  /** Consecutive out-of-band ratio samples. */
  readonly anomalyStreak: number;
  /** Consecutive frozen-timestamp samples. */
  readonly freezeStreak: number;
}

/** Snapshot of one sequence stream. */
export interface StreamSnapshot {
  /** Stream identifier. */
  readonly stream: string;
  /** Highest sequence number accepted. */
  readonly watermark: number;
  /** Number of accepted out-of-order messages in the current window. */
  readonly reordered: number;
  /** Number of duplicates/backwards messages rejected. */
  readonly replays: number;
}

/** Snapshot of one rate bucket. */
export interface RateSnapshot {
  /** Bucket key (action class or `"bytes"`). */
  readonly key: string;
  /** Tokens currently available. */
  readonly available: number;
  /** Bucket capacity. */
  readonly capacity: number;
}

/** One entry in a session's bounded evidence trail. */
export interface EvidenceEntry {
  /** Server timestamp of the violation. */
  readonly at: Milliseconds;
  /** Event type that produced the entry. */
  readonly type: string;
  /** Stable sub-code. */
  readonly code: string;
  /** Suspicion weight contributed. */
  readonly weight: number;
  /** Short explanation. */
  readonly message: string;
  /** Structured evidence. */
  readonly detail: JsonObject;
}

/** Read-only, serialisable view of a session. */
export interface SessionSnapshot<TState> {
  readonly sessionId: SessionId;
  readonly principalId: PrincipalId | null;
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Milliseconds;
  readonly lastSeenAt: Milliseconds;
  readonly idleMs: number;
  /** Last accepted authoritative state, or `null` if none was ever accepted. */
  readonly state: Readonly<TState> | null;
  /** Decayed suspicion score at snapshot time. */
  readonly score: number;
  /** Effective verdict at snapshot time. */
  readonly verdict: Verdict;
  /** Bounded evidence trail, oldest first. */
  readonly evidence: readonly EvidenceEntry[];
  readonly clock: ClockSnapshot;
  readonly streams: readonly StreamSnapshot[];
  readonly rate: readonly RateSnapshot[];
  /** EWMA round-trip time in milliseconds, or `null` before the first sample. */
  readonly rttMs: number | null;
}
