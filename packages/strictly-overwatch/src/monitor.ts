/**
 * `OverwatchMonitor` — behavioural anomaly detection wired into the core engine.
 *
 * ```ts
 * import { StrictlyEngine } from "@martinsuii/strictly";
 * import { OverwatchMonitor } from "@martinsuii/strictly-overwatch";
 *
 * const engine = new StrictlyEngine<PlayerState>({ physics: { positionOf: (s) => s } });
 * const overwatch = new OverwatchMonitor({
 *   engine,                                         // attach in the constructor
 *   sessionFor: (playerId) => sessions.get(playerId) ?? null,
 * });
 *
 * overwatch.on((event) => {
 *   if (event.type === "overwatch.signal") {
 *     moderation.escalate(event.playerId, event.signals, event.risk);
 *   }
 * });
 *
 * // After every authoritative match result:
 * overwatch.recordMatch(playerId, { outcome: "win", performance: 91 });
 * ```
 *
 * When a signal fires it is also forwarded to the core engine via
 * `engine.recordSignal()` as untrusted telemetry, so it contributes to the
 * session's suspicion score (clamped below `kick` by the engine itself).
 *
 * @packageDocumentation
 */

import type {
  SessionId,
  StrictlyEngine,
  StrictlyEvent,
  TelemetrySignal,
} from "@martinsuii/strictly";
import { ms } from "@martinsuii/strictly";

import { computeBaseline, detectSignals, splitHistory } from "./detectors.js";
import { clamp } from "./stats.js";
import type {
  MatchSample,
  OverwatchAssessment,
  OverwatchBaseline,
  OverwatchConfig,
  OverwatchEvent,
  OverwatchEventSink,
  OverwatchSignal,
  OverwatchVerdict,
} from "./types.js";
import {
  overwatchRank,
  resolveOverwatchConfig,
} from "./types.js";

/**
 * The slice of `StrictlyEngine` that overwatch uses.
 *
 * A real `StrictlyEngine<TState>` satisfies this structurally for any
 * `TState`, so attaching is a one-liner and tests can use a stub.
 */
export interface OverwatchEngineHost {
  recordSignal(sessionId: SessionId, signal: TelemetrySignal, at?: number): StrictlyEvent | null;
}

/** Options accepted by `attach()` and the constructor. */
export interface OverwatchAttachOptions {
  /** Map a player id to the core session that should receive the evidence. */
  readonly sessionFor?: (playerId: string) => SessionId | null;
  /** Forward signals into the engine. Defaults to `config.forwardToEngine`. */
  readonly forwardToEngine?: boolean;
}

/** Construction options for {@link OverwatchMonitor}. */
export interface OverwatchMonitorOptions extends OverwatchAttachOptions {
  /** Partial configuration; merged over {@link defaultOverwatchConfig}. */
  readonly config?: Partial<OverwatchConfig>;
  /** Monotonic clock in milliseconds (inject a fake in tests). */
  readonly now?: () => number;
  /** Initial event sink. More can be added with `on()`. */
  readonly sink?: OverwatchEventSink;
  /** Attach to a core engine immediately. */
  readonly engine?: OverwatchEngineHost;
}

/** Per-player retained state. */
interface PlayerState {
  samples: MatchSample[];
  /** Per-detector contribution; replaced, never stacked, so persistent conditions cannot compound. */
  contributions: Record<string, number>;
  risk: number;
  verdict: OverwatchVerdict;
  /** `null` = not latched; `Infinity` = until acknowledged; otherwise a timestamp. */
  latchedUntil: number | null;
  lastAssessment: OverwatchAssessment | null;
}

/**
 * Behavioural overwatch monitor.
 *
 * Feed it finished matches; it emits advisory events and forwards signals to the
 * core engine. It has no timers, no I/O, and never blocks.
 */
export class OverwatchMonitor {
  private readonly config: OverwatchConfig;
  private readonly now: () => number;
  private readonly players = new Map<string, PlayerState>();
  private readonly listeners = new Set<OverwatchEventSink>();
  private readonly recentEvents: OverwatchEvent[] = [];

  private engine: OverwatchEngineHost | null = null;
  private sessionFor: ((playerId: string) => SessionId | null) | null = null;
  private forward = true;
  private disposed = false;

  constructor(options: OverwatchMonitorOptions = {}) {
    this.config = resolveOverwatchConfig(options.config ?? {});
    this.now = options.now ?? (() => Date.now());
    this.forward = options.forwardToEngine ?? this.config.forwardToEngine;
    if (options.sink !== undefined) this.listeners.add(options.sink);
    if (options.engine !== undefined) {
      this.attach(options.engine, {
        ...(options.sessionFor !== undefined ? { sessionFor: options.sessionFor } : {}),
        forwardToEngine: this.forward,
      });
    } else if (options.sessionFor !== undefined) {
      this.sessionFor = options.sessionFor;
    }
  }

  /** Resolved, frozen configuration. */
  get configView(): OverwatchConfig {
    return this.config;
  }

  /** Number of players currently tracked. */
  get playerCount(): number {
    return this.players.size;
  }

  /** `true` once `dispose()` has been called. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  // -------------------------------------------------------------------------
  // Engine integration
  // -------------------------------------------------------------------------

  /**
   * Attach to a core engine.
   *
   * @returns An idempotent detach function.
   */
  attach(engine: OverwatchEngineHost, options: OverwatchAttachOptions = {}): () => void {
    this.assertNotDisposed();
    this.engine = engine;
    if (options.sessionFor !== undefined) this.sessionFor = options.sessionFor;
    if (options.forwardToEngine !== undefined) this.forward = options.forwardToEngine;

    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      if (this.engine === engine) this.engine = null;
    };
  }

  /** Stop forwarding into the engine. */
  detach(): void {
    this.engine = null;
  }

  // -------------------------------------------------------------------------
  // Ingestion
  // -------------------------------------------------------------------------

  /**
   * Record one finished match.
   *
   * @param playerId - Player the result belongs to.
   * @param sample - Match result; `performance` must be finite.
   * @returns The assessment, or `null` for a disposed/invalid monitor.
   */
  recordMatch(playerId: string, sample: MatchSample): OverwatchAssessment | null {
    if (this.disposed) return null;
    if (!Number.isFinite(sample.performance)) return null;

    const at = sample.at ?? ms(this.now());
    const state = this.stateFor(playerId);
    const normalised: MatchSample = { ...sample, at };

    // Always retain history, even while latched, so an acknowledged player is
    // judged on fresh matches rather than a frozen snapshot.
    state.samples.push(normalised);
    if (state.samples.length > this.config.historySize) state.samples.shift();

    if (this.isLatched(state, at)) {
      return this.assessment(playerId, state, at, true);
    }

    const { recent, baseline } = splitHistory(state.samples, this.config.recentWindow);
    const baselineStats = computeBaseline(baseline, this.config);

    this.decayContributions(state);
    if (baselineStats.samples < this.config.minBaselineSamples) {
      return this.assessment(playerId, state, at, false);
    }

    const signals = detectSignals(recent, baseline, this.config);
    for (const signal of signals) {
      // Replace, do not stack: a persistent condition keeps a stable contribution
      // instead of ratcheting the risk up to flag on its own.
      state.contributions[signal.code] = Math.max(
        state.contributions[signal.code] ?? 0,
        Math.max(0, signal.weight),
      );
    }
    state.risk = this.riskFrom(state);

    const previousVerdict = state.verdict;
    const verdict = this.verdictFor(state.risk);
    const changed = verdict !== previousVerdict;
    state.verdict = verdict;

    const assessment: OverwatchAssessment = {
      playerId,
      at,
      verdict,
      risk: state.risk,
      signals,
      baseline: baselineStats,
      recentMatches: recent.length,
      samples: state.samples.length,
      latched: false,
    };
    state.lastAssessment = assessment;

    if (changed && this.config.emitAssessments) {
      this.emit({
        type: "overwatch.assessment",
        at,
        playerId,
        verdict,
        risk: state.risk,
        code: `overwatch.verdict.${verdict}`,
        message: `Overwatch verdict changed to ${verdict}`,
        severity: verdict === "flag" ? "warn" : "info",
        source: "server",
        advisory: true,
        signals,
        detail: { previous: previousVerdict, verdict },
      });
    }

    if (signals.length > 0 && overwatchRank(verdict) >= overwatchRank(this.config.signalAt)) {
      this.fireSignal(playerId, state, assessment);
    }

    return assessment;
  }

  /** Last assessment for a player, or `null` if unknown. */
  assess(playerId: string): OverwatchAssessment | null {
    const state = this.players.get(playerId);
    if (state === undefined || state.lastAssessment === null) return null;
    return { ...state.lastAssessment, latched: this.isLatched(state, this.now()) };
  }

  /** Baseline learned from the current history, or `null` if unknown. */
  baseline(playerId: string): OverwatchBaseline | null {
    const state = this.players.get(playerId);
    if (state === undefined) return null;
    const { baseline } = splitHistory(state.samples, this.config.recentWindow);
    return computeBaseline(baseline, this.config);
  }

  /** All retained matches for a player (oldest first). */
  history(playerId: string): readonly MatchSample[] {
    return this.players.get(playerId)?.samples.slice() ?? [];
  }

  /**
   * Clear the latch after a human review, allowing future anomalies to signal
   * again. History and risk are retained.
   */
  acknowledge(playerId: string): boolean {
    const state = this.players.get(playerId);
    if (state === undefined || state.latchedUntil === null) return false;
    state.latchedUntil = null;
    const at = ms(this.now());
    this.emit({
      type: "overwatch.acknowledged",
      at,
      playerId,
      verdict: state.verdict,
      risk: state.risk,
      code: "overwatch.acknowledged",
      message: "Overwatch signal acknowledged; monitoring resumes",
      severity: "info",
      source: "server",
      advisory: true,
      signals: [],
      detail: {},
    });
    return true;
  }

  /** Forget everything about a player (history, risk, latch). */
  reset(playerId: string): boolean {
    const existed = this.players.delete(playerId);
    if (existed) {
      const at = ms(this.now());
      this.emit({
        type: "overwatch.reset",
        at,
        playerId,
        verdict: "normal",
        risk: 0,
        code: "overwatch.reset",
        message: "Overwatch state reset",
        severity: "info",
        source: "server",
        advisory: true,
        signals: [],
        detail: {},
      });
    }
    return existed;
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  /** Subscribe to overwatch events. Returns an idempotent unsubscribe. */
  on(sink: OverwatchEventSink): () => void {
    this.listeners.add(sink);
    return () => {
      this.listeners.delete(sink);
    };
  }

  /** Recent events, oldest first (bounded to 256). */
  recent(limit = this.recentEvents.length): readonly OverwatchEvent[] {
    return this.recentEvents.slice(Math.max(0, this.recentEvents.length - limit));
  }

  /** Remove and return buffered events. */
  drain(): OverwatchEvent[] {
    return this.recentEvents.splice(0);
  }

  /** Release all state. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.players.clear();
    this.listeners.clear();
    this.recentEvents.length = 0;
    this.engine = null;
    this.sessionFor = null;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Fetch (or create) per-player state. */
  private stateFor(playerId: string): PlayerState {
    let state = this.players.get(playerId);
    if (state === undefined) {
      state = {
        samples: [],
        contributions: {},
        risk: 0,
        verdict: "normal",
        latchedUntil: null,
        lastAssessment: null,
      };
      this.players.set(playerId, state);
    }
    return state;
  }

  /** Build a read-only assessment from current state. */
  private assessment(
    playerId: string,
    state: PlayerState,
    at: number,
    latched: boolean,
  ): OverwatchAssessment {
    const { recent, baseline } = splitHistory(state.samples, this.config.recentWindow);
    return {
      playerId,
      at: ms(at),
      verdict: state.verdict,
      risk: state.risk,
      signals: state.lastAssessment?.signals ?? [],
      baseline: computeBaseline(baseline, this.config),
      recentMatches: recent.length,
      samples: state.samples.length,
      latched,
    };
  }

  /** Whether a signal is currently suppressed by the latch. */
  private isLatched(state: PlayerState, at: number): boolean {
    return (
      state.latchedUntil !== null &&
      (state.latchedUntil === Number.POSITIVE_INFINITY || at < state.latchedUntil)
    );
  }

  /** Decay every per-detector contribution by one match. */
  private decayContributions(state: PlayerState): void {
    for (const code of Object.keys(state.contributions)) {
      const decayed = (state.contributions[code] ?? 0) * this.config.riskDecayPerMatch;
      if (decayed < 0.05) delete state.contributions[code];
      else state.contributions[code] = decayed;
    }
  }

  /** Sum of current contributions, clamped to the risk ceiling. */
  private riskFrom(state: PlayerState): number {
    let total = 0;
    for (const value of Object.values(state.contributions)) total += value;
    return clamp(total, 0, 100);
  }

  /** Map risk to a verdict. */
  private verdictFor(risk: number): OverwatchVerdict {
    const thresholds = this.config.thresholds;
    if (risk >= thresholds.flag) return "flag";
    if (risk >= thresholds.review) return "review";
    if (risk >= thresholds.watch) return "watch";
    return "normal";
  }

  /** Emit the one-shot signal, latch, and forward evidence to the engine. */
  private fireSignal(
    playerId: string,
    state: PlayerState,
    assessment: OverwatchAssessment,
  ): void {
    const at = assessment.at;
    const verdict = assessment.verdict;

    if (this.config.emitOnce) {
      state.latchedUntil =
        this.config.latchMs > 0 ? at + this.config.latchMs : Number.POSITIVE_INFINITY;
    }

    const event: OverwatchEvent = {
      type: "overwatch.signal",
      at,
      playerId,
      verdict,
      risk: assessment.risk,
      code: assessment.signals[0]?.code ?? "overwatch.signal",
      message:
        verdict === "flag"
          ? "Player performance is statistically implausible for their baseline"
          : "Player performance deviates sharply from their baseline",
      severity:
        verdict === "flag" ? "critical" : verdict === "review" ? "warn" : "notice",
      source: "server",
      advisory: true,
      signals: assessment.signals,
      detail: {
        baselineSamples: assessment.baseline.samples,
        recentMatches: assessment.recentMatches,
        baselineMedian: assessment.baseline.median,
        risk: assessment.risk,
      },
    };
    this.emit(event);

    if (this.forward && this.engine !== null) {
      const sessionId = this.sessionFor?.(playerId) ?? null;
      if (sessionId !== null) {
        for (const signal of assessment.signals) {
          this.forwardSignal(sessionId, signal, verdict, at);
        }
      }
    }

    // The returned assessment should reflect the latch immediately.
    state.lastAssessment = { ...assessment, latched: state.latchedUntil !== null };
  }

  /** Forward one signal into the core engine as untrusted telemetry. */
  private forwardSignal(
    sessionId: SessionId,
    signal: OverwatchSignal,
    verdict: OverwatchVerdict,
    at: number,
  ): void {
    const engine = this.engine;
    if (engine === null) return;
    try {
      engine.recordSignal(
        sessionId,
        {
          code: signal.code,
          weight: signal.weight,
          severity: verdict === "flag" ? "warn" : "notice",
          detail: { ...signal.detail, verdict, confidence: signal.confidence },
        },
        at,
      );
    } catch {
      // A host engine must never be able to break match recording.
    }
  }

  /** Deliver an event to the buffer and every listener, isolating throws. */
  private emit(event: OverwatchEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > 256) this.recentEvents.shift();

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Telemetry/diagnostics failures must not affect gameplay.
      }
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error("strictly-overwatch: monitor has been disposed");
  }
}

/** Convenience: construct a monitor already attached to an engine. */
export const attachOverwatch = (
  engine: OverwatchEngineHost,
  options: OverwatchMonitorOptions = {},
): OverwatchMonitor =>
  new OverwatchMonitor({ ...options, engine });

/** Re-export the core engine type for typing helpers in host code. */
export type { StrictlyEngine };
