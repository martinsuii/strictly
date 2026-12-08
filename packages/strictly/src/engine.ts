/**
 * `StrictlyEngine` — the authoritative validation composition root.
 *
 * One engine instance owns every session's guards and a single bounded event
 * bus. The hot path (`ingest`) is synchronous, allocation-light, and does no
 * I/O: hosts decide what to do with the returned {@link ValidationResult} and
 * consume events through `on()` / `drain()`.
 *
 * @example
 * ```ts
 * import { StrictlyEngine } from "@martinsuii/strictly";
 *
 * const engine = new StrictlyEngine<{ x: number; y: number; z: number }>({
 *   physics: { positionOf: (s) => s },
 * });
 *
 * const sessionId = engine.createSession();
 * const result = engine.ingest(sessionId, {
 *   type: "move",
 *   seq: 1,
 *   clientTs: performance.now(),
 *   dtMs: 33,
 *   state: { x: 0, y: 0, z: 0 },
 * });
 *
 * if (!result.accepted) socket.close(1008, result.reason ?? "rejected");
 * ```
 *
 * @packageDocumentation
 */

import { randomUUID } from "node:crypto";

import { ClockGuard } from "./clock.js";
import { EventBus } from "./events.js";
import { PhysicsGuard } from "./physics.js";
import { RateGuard, throttleUntil } from "./rate.js";
import { NonceCache, SequenceGuard, nonceFingerprint } from "./sequence.js";
import { SessionStore } from "./sessions.js";
import { StateGuard } from "./state.js";
import { SuspicionScorer } from "./suspicion.js";
import { defaultConfig, resolveConfig } from "./types/config.js";
import type { StrictlyConfig, StrictlyConfigInput } from "./types/config.js";
import type {
  EventSink,
  EventType,
  Severity,
  StrictlyEvent,
  ViolationCode,
} from "./types/events.js";
import type {
  InboundEnvelope,
  PhysicsModel,
  ServerEvidence,
  StrictlyEngineOptions,
  TelemetrySignal,
} from "./types/engine.js";
import type {
  JsonObject,
  Milliseconds,
  PrincipalId,
  SessionId,
} from "./types/primitives.js";
import { asSessionId, clamp, ms } from "./types/primitives.js";
import type { Rule } from "./types/rules.js";
import type { CreateResult } from "./sessions.js";
import type { EvidenceEntry, SessionInit, SessionSnapshot } from "./types/session.js";
import type { RejectReason, ValidationResult } from "./types/verdict.js";
import type { Vec3 } from "./types/physics.js";

/** Per-session state owned by the engine. */
interface EngineSession<TState> {
  readonly id: SessionId;
  readonly principalId: PrincipalId | null;
  readonly metadata: Readonly<Record<string, string>>;
  readonly createdAt: Milliseconds;
  lastSeenAt: Milliseconds;
  state: TState | null;
  lastPosition: Vec3 | null;
  readonly clock: ClockGuard;
  readonly sequences: SequenceGuard;
  readonly nonces: NonceCache;
  readonly rate: RateGuard;
  readonly suspicion: SuspicionScorer;
  readonly physics: PhysicsGuard;
  /** Whether `suspicion_raised` has fired for this session. */
  warned: boolean;
}

/** Mutable accumulator for one `ingest` call. */
interface IngestContext<TState> {
  readonly session: EngineSession<TState>;
  readonly envelope: InboundEnvelope<TState>;
  readonly at: Milliseconds;
  readonly dtMs: number;
  reason: RejectReason | null;
  throttledUntil: Milliseconds | null;
  readonly violations: StrictlyEvent[];
}

/** Options for {@link StrictlyEngine}. */
export type EngineOptions<TState> = StrictlyEngineOptions<TState>;

/**
 * Authoritative anti-cheat engine.
 *
 * @typeParam TState - Authoritative per-session state shape (e.g. position,
 *   health, phase). Use `unknown` for state-agnostic deployments.
 */
export class StrictlyEngine<TState = unknown> {
  private readonly config: StrictlyConfig;
  private readonly now: () => number;
  private readonly bus: EventBus;
  private readonly store: SessionStore<EngineSession<TState>>;
  private readonly physicsModel: PhysicsModel<TState> | undefined;
  private readonly stateGuard: StateGuard<TState>;
  private readonly sweepTimer: ReturnType<typeof setInterval> | null;
  private eventSeq = 0;
  private disposed = false;

  /**
   * @param options - Config overrides, clock injection, physics model, rules.
   * @throws {TypeError} When the resolved config is structurally invalid.
   */
  constructor(options: EngineOptions<TState> = {}) {
    this.config = resolveConfig(options.config ?? {});
    this.now = options.now ?? defaultNow;
    this.physicsModel = options.physics;
    this.stateGuard = new StateGuard<TState>(options.rules ?? [], "first-failure");

    this.bus = new EventBus({
      capacity: 1024,
      overflow: "drop-oldest",
      ...(options.sink !== undefined ? { sink: options.sink } : {}),
      onListenerError: (error, event) => {
        // Never recurse: build the diagnostic event directly and emit it once.
        try {
          this.bus.emit(
            this.buildEvent(
              "listener_error",
              "warn",
              event.sessionId,
              this.timestamp(),
              "events.listener_error",
              "An event sink threw",
              { error: error instanceof Error ? error.message : String(error) },
              0,
              0,
              "server",
            ),
          );
        } catch {
          // Diagnostics are best-effort only.
        }
      },
    });

    this.store = new SessionStore<EngineSession<TState>>({
      config: this.config.sessions,
      now: this.now,
      lastSeen: (session) => session.lastSeenAt,
      onEvict: (sessionId, session, reason) => {
        this.bus.emit(
          this.buildEvent(
            "session_evicted",
            "info",
            sessionId,
            this.timestamp(),
            `session.${reason}`,
            `Session removed (${reason})`,
            { reason, ageMs: this.timestamp() - session.createdAt },
            0,
            session.suspicion.scoreAt(this.timestamp()),
            "server",
          ),
        );
      },
    });

    this.sweepTimer =
      options.autoSweep === true && this.config.sessions.sweepIntervalMs !== undefined
        ? setInterval(
            () => {
              this.sweep();
            },
            this.config.sessions.sweepIntervalMs,
          )
        : null;
    // Never keep the process alive just for session cleanup.
    this.sweepTimer?.unref?.();
  }

  /** Resolved, frozen configuration in use. */
  get configView(): StrictlyConfig {
    return this.config;
  }

  /** Number of live sessions. */
  get sessionCount(): number {
    return this.store.size;
  }

  // -------------------------------------------------------------------------
  // Session lifecycle
  // -------------------------------------------------------------------------

  /**
   * Create a session.
   *
   * @param init - Optional initial state, principal and metadata.
   * @returns The new {@link SessionId}.
   */
  createSession(init: SessionInit<TState> = {}): SessionId {
    this.assertNotDisposed();
    const at = this.timestamp();
    const id = asSessionId(randomUUID());
    const session: EngineSession<TState> = {
      id,
      principalId: init.principalId ?? null,
      metadata: init.metadata ?? {},
      createdAt: at,
      lastSeenAt: at,
      state: init.state ?? null,
      lastPosition:
        init.state !== undefined && this.physicsModel !== undefined
          ? this.physicsModel.positionOf(init.state)
          : null,
      clock: new ClockGuard(this.config.clock, this.now),
      sequences: new SequenceGuard(this.config.sequence),
      nonces: new NonceCache(
        this.config.sequence.nonceCacheSize,
        this.config.sequence.nonceTtlMs,
        this.now,
      ),
      rate: new RateGuard(this.config.rate, this.now),
      suspicion: new SuspicionScorer(this.config.suspicion, at),
      physics: new PhysicsGuard(this.config.physics),
      warned: false,
    };

    const created: CreateResult<EngineSession<TState>> = this.store.create(id, session);
    void created;
    return id;
  }

  /** `true` when the session exists. */
  hasSession(sessionId: SessionId): boolean {
    return this.store.has(sessionId);
  }

  /**
   * Close a session and free its state immediately.
   *
   * @returns `true` when the session existed.
   */
  closeSession(sessionId: SessionId): boolean {
    return this.store.delete(sessionId, "closed");
  }

  /** Evict idle sessions; see {@link SessionStore.sweep}. */
  sweep(at: number = this.now()): readonly SessionId[] {
    return this.store.sweep(at);
  }

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  /**
   * Validate one inbound envelope.
   *
   * Checks run cheapest-first and short-circuit once the frame is rejected by
   * rate limiting, so a flood costs O(1) rather than running every detector.
   *
   * @param sessionId - Session the envelope belongs to.
   * @param envelope - Message to validate.
   * @returns A pure {@link ValidationResult}; also emits events to subscribers.
   */
  ingest(
    sessionId: SessionId,
    envelope: InboundEnvelope<TState>,
  ): ValidationResult<TState> {
    const at = this.timestamp();
    const session = this.store.get(sessionId);

    if (session === undefined) {
      const event = this.buildEvent(
        "session_unknown",
        "warn",
        sessionId,
        at,
        "session.unknown",
        "Envelope referenced an unknown session",
        { operation: "ingest" },
        0,
        0,
        "server",
      );
      this.bus.emit(event);
      return {
        accepted: false,
        verdict: "kick",
        score: 0,
        sessionId,
        violations: [event],
        state: null,
        reason: "unknown_session",
        at,
      };
    }

    const dtMs =
      envelope.dtMs !== undefined && Number.isFinite(envelope.dtMs)
        ? envelope.dtMs
        : at - session.lastSeenAt;

    const context: IngestContext<TState> = {
      session,
      envelope,
      at,
      dtMs,
      reason: null,
      throttledUntil: null,
      violations: [],
    };

    this.checkRate(context);
    if (context.reason === null) this.checkSequence(context);
    if (context.reason === null) this.checkNonce(context);
    if (context.reason === null) this.checkClock(context);
    if (context.reason === null) this.checkPhysics(context);
    if (context.reason === null) this.checkState(context);

    return this.finalize(context);
  }

  /**
   * Report server-observed evidence (trusted, `source: "server"`).
   *
   * Intended for host modules that make detections outside the built-in guards,
   * such as mirage decoy hits. Unlike {@link recordSignal}, the evidence is
   * trusted: it participates in normal suspicion math and can reach any verdict.
   * The engine still performs no action on its own.
   *
   * @param sessionId - Session the evidence belongs to.
   * @param evidence - Code, weight, severity and structured detail.
   * @param at - Server timestamp override.
   * @returns The emitted event, or `null` for an unknown session.
   */
  reportServerEvidence(
    sessionId: SessionId,
    evidence: ServerEvidence,
    at: number = this.now(),
  ): StrictlyEvent | null {
    const session = this.store.get(sessionId);
    if (session === undefined) return null;

    const timestamp = ms(at);
    const weight = clamp(evidence.weight, 0, this.config.suspicion.maxScore);
    const detail: JsonObject = {
      evidenceCode: evidence.code,
      requestedWeight: evidence.weight,
      ...(evidence.detail ?? {}),
    };

    return this.applyViolation(
      {
        session,
        envelope: { type: "evidence" },
        at: timestamp,
        dtMs: 0,
        reason: null,
        throttledUntil: null,
        violations: [],
      },
      "server_evidence",
      evidence.severity ?? "warn",
      evidence.code,
      evidence.message ?? "Server-observed evidence",
      detail,
      weight,
      "server",
    );
  }

  /**
   * Record an untrusted client-reported signal.
   *
   * Signals can raise suspicion up to the tier *below* `kick` — they are
   * corroboration, never a punishment trigger. The contribution is clamped so
   * client telemetry alone can never reach the `kick` threshold.
   *
   * @returns The emitted event, or `null` for an unknown session.
   */
  recordSignal(
    sessionId: SessionId,
    signal: TelemetrySignal,
    at: number = this.now(),
  ): StrictlyEvent | null {
    const session = this.store.get(sessionId);
    if (session === undefined) return null;

    const timestamp = ms(at);
    const baseWeight = signal.weight ?? session.suspicion.weightFor("input_jitter");
    const kickThreshold = this.config.suspicion.thresholds.kick;
    const headroom = Math.max(0, kickThreshold - 1 - session.suspicion.scoreAt(timestamp));
    const weight = clamp(baseWeight, 0, headroom);

    const event = this.applyViolation(
      {
        session,
        envelope: { type: "telemetry" },
        at: timestamp,
        dtMs: 0,
        reason: null,
        throttledUntil: null,
        violations: [],
      },
      "input_jitter",
      signal.severity ?? "notice",
      signal.code,
      "Untrusted client telemetry signal",
      signal.detail ?? {},
      weight,
      "client",
    );
    return event;
  }

  /** Feed a heartbeat RTT sample used to correct clock offset. */
  heartbeatRtt(sessionId: SessionId, rttMs: number): void {
    this.store.peek(sessionId)?.clock.observeRtt(rttMs);
  }

  /** Snapshot a session for diagnostics/admin tooling. */
  snapshot(sessionId: SessionId): SessionSnapshot<TState> | null {
    const session = this.store.peek(sessionId);
    if (session === undefined) return null;
    const at = this.timestamp();
    const suspicion = session.suspicion.snapshot(at);

    return {
      sessionId: session.id,
      principalId: session.principalId,
      metadata: session.metadata,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt,
      idleMs: at - session.lastSeenAt,
      state: session.state,
      score: suspicion.score,
      verdict: suspicion.verdict,
      evidence: suspicion.evidence,
      clock: session.clock.snapshot(),
      streams: session.sequences.snapshot(),
      rate: session.rate.snapshot(),
      rttMs: session.clock.rttMs,
    };
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  /** Subscribe to events. Returns an idempotent unsubscribe function. */
  on(sink: EventSink): () => void {
    return this.bus.subscribe(sink);
  }

  /** Subscribe once; the sink removes itself after the first event. */
  once(sink: EventSink): () => void {
    const unsubscribe = this.bus.subscribe((event) => {
      unsubscribe();
      sink(event);
    });
    return unsubscribe;
  }

  /** Retained events, oldest first (does not clear the buffer). */
  recent(limit?: number): readonly StrictlyEvent[] {
    return this.bus.recent(limit);
  }

  /** Remove and return every retained event. */
  drain(): StrictlyEvent[] {
    return this.bus.drain();
  }

  /** Events dropped due to buffer overflow since construction. */
  get droppedEvents(): number {
    return this.bus.dropped;
  }

  // -------------------------------------------------------------------------
  // Disposal
  // -------------------------------------------------------------------------

  /** Release all sessions, subscribers and timers. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.sweepTimer !== null) clearInterval(this.sweepTimer);
    this.store.dispose();
    this.bus.dispose();
  }

  // -------------------------------------------------------------------------
  // Checks
  // -------------------------------------------------------------------------

  /** Rate limiting. Cheap; short-circuits the rest of the pipeline. */
  private checkRate(context: IngestContext<TState>): void {
    const decision = context.session.rate.consume(
      context.envelope.type,
      context.envelope.bytes,
    );
    if (decision.allowed) return;

    const detail: JsonObject = {
      action: decision.action,
      capacity: decision.actionDecision.capacity,
      refillPerSecond: this.config.rate.buckets[decision.action]?.refillPerSecond ?? 0,
      available: decision.actionDecision.available,
      requested: 1,
      retryAfterMs: decision.retryAfterMs,
    };
    this.applyViolation(
      context,
      "rate_exceeded",
      "warn",
      "rate.exceeded",
      "Rate limit exceeded",
      detail,
    );
    context.reason ??= "rate_limited";
    context.throttledUntil = throttleUntil(context.at, decision.retryAfterMs);
  }

  /** Sequence watermark + replay window. */
  private checkSequence(context: IngestContext<TState>): void {
    const seq = context.envelope.seq;
    if (seq === undefined) return;

    const stream = context.envelope.stream ?? "default";
    const check = context.session.sequences.check(stream, seq);
    context.session.lastSeenAt = context.at;

    switch (check.status) {
      case "accept":
        return;
      case "invalid":
        context.reason ??= "malformed_envelope";
        return;
      case "duplicate":
      case "backwards":
        this.applyViolation(
          context,
          "sequence_replay",
          "critical",
          `sequence.${check.status}`,
          "Replayed or backwards sequence number",
          { stream, seq, watermark: check.watermark, kind: check.status },
        );
        context.reason ??= "replay";
        return;
      case "out_of_window":
        this.applyViolation(
          context,
          "sequence_out_of_window",
          "warn",
          "sequence.out_of_window",
          "Sequence number is outside the replay window",
          {
            stream,
            seq,
            watermark: check.watermark,
            windowBits: this.config.sequence.replayWindowBits,
          },
        );
        context.reason ??= "replay";
        return;
    }
  }

  /** Nonce replay protection. */
  private checkNonce(context: IngestContext<TState>): void {
    const nonce = context.envelope.nonce;
    if (nonce === undefined) return;
    if (context.session.nonces.claim(nonce) === "new") return;

    this.applyViolation(
      context,
      "nonce_reused",
      "critical",
      "nonce.reused",
      "Nonce was already used",
      {
        nonceFingerprint: nonceFingerprint(nonce),
        ttlMs: this.config.sequence.nonceTtlMs,
        cacheSize: this.config.sequence.nonceCacheSize,
      },
    );
    context.reason ??= "replay";
  }

  /** Clock skew, speed and freeze detection. */
  private checkClock(context: IngestContext<TState>): void {
    const clientTs = context.envelope.clientTs;
    if (clientTs === undefined) return;

    const sample = context.session.clock.sample(clientTs);
    for (const finding of sample.findings) {
      const code: ViolationCode =
        finding.kind === "backwards"
          ? "clock_backwards"
          : finding.kind === "freeze"
            ? "clock_freeze"
            : finding.kind === "speed"
              ? "clock_speed_anomaly"
              : "clock_skew";

      this.applyViolation(
        context,
        code,
        finding.severity,
        finding.code,
        finding.message,
        finding.detail,
      );

      // Skew alone is informational (device clocks drift). Freeze/backwards are
      // tolerated for the frame but flagged; sustained speed anomalies reject.
      if (finding.kind === "speed") context.reason ??= "clock_anomaly";
    }
  }

  /** Physics plausibility + prediction reconciliation. */
  private checkPhysics(context: IngestContext<TState>): void {
    const { envelope, session } = context;
    if (envelope.state === undefined || this.physicsModel === undefined) return;

    const nextPosition = this.physicsModel.positionOf(envelope.state);
    const findings = session.physics.validate(
      session.lastPosition,
      nextPosition,
      context.dtMs,
    );

    for (const finding of findings) {
      this.applyViolation(
        context,
        "physics_violation",
        finding.kind === "teleport" ? "critical" : "warn",
        finding.code,
        finding.message,
        {
          kind: finding.kind,
          observed: finding.observed,
          limit: finding.limit,
          dtMs: finding.dtMs,
        },
      );
      if (finding.kind !== "dt") context.reason ??= "physics_violation";
    }

    if (envelope.predicted !== undefined) {
      const reconciliation = session.physics.reconcile(
        nextPosition,
        envelope.predicted,
        context.dtMs,
      );
      if (reconciliation !== null) {
        this.applyViolation(
          context,
          "physics_violation",
          "notice",
          reconciliation.code,
          reconciliation.message,
          {
            kind: reconciliation.kind,
            observed: reconciliation.observed,
            limit: reconciliation.limit,
            dtMs: reconciliation.dtMs,
          },
        );
      }
    }
  }

  /** Application rules against the proposed state. */
  private checkState(context: IngestContext<TState>): void {
    const { envelope, session } = context;
    if (envelope.state === undefined) return;

    const failures = this.stateGuard.validate({
      sessionId: session.id,
      at: context.at,
      previous: session.state,
      next: envelope.state,
      dtMs: context.dtMs,
    });

    for (const failure of failures) {
      this.applyViolation(
        context,
        "state_violation",
        "warn",
        failure.code,
        "Authoritative state rule rejected the transition",
        failure.detail,
        failure.weight,
      );
      context.reason ??= "state_violation";
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Apply suspicion, emit the violation event, and emit escalation events. */
  private applyViolation(
    context: IngestContext<TState>,
    type: ViolationCode,
    severity: Severity,
    code: string,
    message: string,
    detail: JsonObject,
    weightOverride?: number,
    source: "server" | "client" = "server",
  ): StrictlyEvent {
    const session = context.session;
    const weight = weightOverride ?? session.suspicion.weightFor(type);
    const evidence: EvidenceEntry = {
      at: context.at,
      type,
      code,
      weight,
      message,
      detail,
    };
    const update = session.suspicion.add(weight, context.at, evidence);

    const event = this.buildEvent(
      type,
      severity,
      session.id,
      context.at,
      code,
      message,
      detail,
      weight,
      update.score,
      source,
    );
    context.violations.push(event);
    this.bus.emit(event);

    if (update.previousVerdict === "allow" && update.verdict !== "allow" && !session.warned) {
      session.warned = true;
      const raised = this.buildEvent(
        "suspicion_raised",
        "notice",
        session.id,
        context.at,
        "suspicion.raised",
        "Session suspicion crossed the reporting threshold",
        {
          score: update.score,
          threshold: this.config.suspicion.thresholds.warn,
          verdict: update.verdict,
          cause: code,
        },
        0,
        update.score,
        "server",
      );
      context.violations.push(raised);
      this.bus.emit(raised);
    } else if (update.escalated) {
      const escalated = this.buildEvent(
        "verdict_escalated",
        update.verdict === "kick" ? "critical" : "warn",
        session.id,
        context.at,
        "verdict.escalated",
        "Verdict escalated",
        {
          from: update.previousVerdict,
          to: update.verdict,
          score: update.score,
          cause: code,
        },
        0,
        update.score,
        "server",
      );
      context.violations.push(escalated);
      this.bus.emit(escalated);
    }

    return event;
  }

  /** Compute the final verdict, apply accepted state, and build the result. */
  private finalize(context: IngestContext<TState>): ValidationResult<TState> {
    const { session, envelope, at } = context;
    session.lastSeenAt = at;

    const suspicion = session.suspicion.snapshot(at);
    let reason = context.reason;
    if (reason === null && suspicion.verdict === "kick") reason = "kicked";
    const accepted = reason === null;

    if (accepted && envelope.state !== undefined) {
      session.state = envelope.state;
      if (this.physicsModel !== undefined) {
        session.lastPosition = this.physicsModel.positionOf(envelope.state);
      }
    }

    return {
      accepted,
      verdict: suspicion.verdict,
      score: suspicion.score,
      sessionId: session.id,
      violations: context.violations.length === 0 ? EMPTY_EVENTS : context.violations,
      state: accepted && envelope.state !== undefined ? envelope.state : null,
      ...(context.throttledUntil !== null
        ? { throttledUntil: context.throttledUntil }
        : {}),
      reason,
      at,
    };
  }

  /** Build a discriminated event with a monotonically increasing id. */
  private buildEvent(
    type: EventType,
    severity: Severity,
    sessionId: SessionId | null,
    at: Milliseconds,
    code: string,
    message: string,
    detail: JsonObject,
    weight: number,
    suspicionAfter: number,
    source: "server" | "client",
  ): StrictlyEvent {
    this.eventSeq += 1;
    // The detail payload is produced by the call site for the matching `type`;
    // the assertion only bridges the shared builder to the discriminated union.
    return {
      id: String(this.eventSeq),
      type,
      severity,
      source,
      sessionId,
      at,
      code,
      message,
      detail,
      weight,
      suspicionAfter,
    } as unknown as StrictlyEvent;
  }

  /** Current server timestamp as a branded millisecond value. */
  private timestamp(): Milliseconds {
    return ms(this.now());
  }

  /** Throw if the engine was disposed (programming error, not attacker input). */
  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("strictly: engine has been disposed");
    }
  }
}

/** Shared empty violations list. */
const EMPTY_EVENTS: readonly StrictlyEvent[] = Object.freeze([]);

/** Default clock: monotonic when available, wall clock otherwise. */
const defaultNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

/** Re-export the rule type for hosts composing engines with custom rules. */
export type { Rule, StrictlyConfig, StrictlyConfigInput };
