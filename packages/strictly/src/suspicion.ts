/**
 * Decaying suspicion scoring.
 *
 * Each session accumulates weighted evidence; the score decays exponentially
 * with a configurable half-life so old violations become irrelevant. A verdict
 * is derived from ascending thresholds with hysteresis, which prevents a session
 * from flapping between tiers while its score hovers near a boundary.
 *
 * Design notes:
 * - Decay is computed lazily on read (`score × 0.5^(Δt / halfLife)`), so an idle
 *   session costs nothing and no timers are involved.
 * - Evidence is kept in a bounded ring for `explain()`; the ring is only touched
 *   when something actually happens.
 *
 * @packageDocumentation
 */

import type { SuspicionConfig } from "./types/config.js";
import type { EvidenceEntry } from "./types/session.js";
import type { Verdict } from "./types/verdict.js";
import { verdictRank } from "./types/verdict.js";

/** Result of recording suspicion. */
export interface SuspicionUpdate {
  /** Decayed score before the new weight was applied. */
  readonly previousScore: number;
  /** Score after applying the weight and clamping. */
  readonly score: number;
  /** Verdict before this update. */
  readonly previousVerdict: Verdict;
  /** Verdict after this update. */
  readonly verdict: Verdict;
  /** `true` when the verdict became stricter. */
  readonly escalated: boolean;
  /** `true` when the verdict became more permissive. */
  readonly deescalated: boolean;
}

/** Point-in-time view of a session's suspicion. */
export interface SuspicionSnapshot {
  readonly score: number;
  readonly verdict: Verdict;
  readonly evidence: readonly EvidenceEntry[];
}

/** Fixed-capacity ring buffer; O(1) push, no array growth over time. */
class EvidenceRing {
  private readonly slots: (EvidenceEntry | undefined)[];
  private head = 0;
  private filled = 0;

  constructor(capacity: number) {
    this.slots = new Array<EvidenceEntry | undefined>(capacity).fill(undefined);
  }

  push(entry: EvidenceEntry): void {
    this.slots[this.head] = entry;
    this.head = (this.head + 1) % this.slots.length;
    if (this.filled < this.slots.length) this.filled += 1;
  }

  /** Oldest-first copy. */
  toArray(): EvidenceEntry[] {
    const out: EvidenceEntry[] = [];
    const capacity = this.slots.length;
    const start = (this.head - this.filled + capacity) % capacity;
    for (let i = 0; i < this.filled; i += 1) {
      const entry = this.slots[(start + i) % capacity];
      if (entry !== undefined) out.push(entry);
    }
    return out;
  }

  clear(): void {
    this.slots.fill(undefined);
    this.head = 0;
    this.filled = 0;
  }
}

/** Decaying, thresholded suspicion score for one session. */
export class SuspicionScorer {
  private readonly config: SuspicionConfig;
  private readonly evidence: EvidenceRing;
  private score = 0;
  private lastUpdate: number;
  private currentVerdict: Verdict = "allow";

  /**
   * @param config - Weights, half-life, thresholds and hysteresis.
   * @param initiallyAt - Timestamp used as the decay reference.
   */
  constructor(config: SuspicionConfig, initiallyAt: number) {
    this.config = config;
    this.evidence = new EvidenceRing(config.evidenceLimit);
    this.lastUpdate = initiallyAt;
  }

  /** Decayed score at `at`, without mutating state. */
  scoreAt(at: number): number {
    return this.decay(this.score, at);
  }

  /** Verdict the score would produce at `at` (read-only). */
  verdictAt(at: number): Verdict {
    return this.resolveVerdict(this.scoreAt(at));
  }

  /** Weight for a violation code, falling back to the configured default. */
  weightFor(code: string): number {
    const weights: Readonly<Record<string, number | undefined>> = this.config.weights;
    const weight = weights[code];
    return typeof weight === "number" ? weight : this.config.fallbackWeight;
  }

  /**
   * Apply a weighted violation.
   *
   * @param weight - Suspicion points to add (typically {@link weightFor}).
   * @param at - Server timestamp.
   * @param entry - Optional evidence record for `explain()`.
   */
  add(weight: number, at: number, entry?: EvidenceEntry): SuspicionUpdate {
    const previousScore = this.scoreAt(at);
    const previousVerdict = this.currentVerdict;

    this.score = Math.min(this.config.maxScore, previousScore + Math.max(0, weight));
    this.lastUpdate = at;

    if (entry !== undefined) this.evidence.push(entry);

    this.currentVerdict = this.resolveVerdict(this.score);
    return {
      previousScore,
      score: this.score,
      previousVerdict,
      verdict: this.currentVerdict,
      escalated: verdictRank(this.currentVerdict) > verdictRank(previousVerdict),
      deescalated: verdictRank(this.currentVerdict) < verdictRank(previousVerdict),
    };
  }

  /**
   * Recompute the verdict against the decayed score without adding weight.
   *
   * Call this on a natural tick if hosts want de-escalation events between
   * violations.
   */
  refresh(at: number): SuspicionUpdate | null {
    const previousScore = this.scoreAt(at);
    const previousVerdict = this.currentVerdict;
    this.score = previousScore;
    this.lastUpdate = at;
    this.currentVerdict = this.resolveVerdict(this.score);
    if (this.currentVerdict === previousVerdict) return null;
    return {
      previousScore,
      score: this.score,
      previousVerdict,
      verdict: this.currentVerdict,
      escalated: verdictRank(this.currentVerdict) > verdictRank(previousVerdict),
      deescalated: verdictRank(this.currentVerdict) < verdictRank(previousVerdict),
    };
  }

  /** Bounded evidence trail, oldest first. */
  explain(): readonly EvidenceEntry[] {
    return this.evidence.toArray();
  }

  /** Full snapshot at `at`. */
  snapshot(at: number): SuspicionSnapshot {
    return {
      score: this.scoreAt(at),
      verdict: this.verdictAt(at),
      evidence: this.evidence.toArray(),
    };
  }

  /** Reset score and evidence (e.g. after an admin pardon). */
  reset(at: number): void {
    this.score = 0;
    this.lastUpdate = at;
    this.currentVerdict = "allow";
    this.evidence.clear();
  }

  /** Exponential decay with a half-life, clamped for clock regressions. */
  private decay(score: number, at: number): number {
    if (score === 0) return 0;
    const elapsed = at - this.lastUpdate;
    if (elapsed <= 0) return score;
    const factor = Math.pow(0.5, elapsed / this.config.decayHalfLifeMs);
    const decayed = score * factor;
    return decayed < 1e-6 ? 0 : decayed;
  }

  /** Map a score to a verdict, applying hysteresis to existing tiers. */
  private resolveVerdict(score: number): Verdict {
    const thresholds = this.config.thresholds;
    const hysteresis = this.config.hysteresis;
    const currentRank = verdictRank(this.currentVerdict);

    const tiers: readonly (readonly [Verdict, number])[] = [
      ["warn", thresholds.warn],
      ["throttle", thresholds.throttle],
      ["review", thresholds.review],
      ["kick", thresholds.kick],
    ];

    let verdict: Verdict = "allow";
    for (const [tier, threshold] of tiers) {
      const stays = currentRank >= verdictRank(tier);
      const boundary = stays ? threshold - hysteresis : threshold;
      if (score >= boundary) verdict = tier;
    }
    return verdict;
  }
}
