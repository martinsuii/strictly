/**
 * Client-side friction ladder.
 *
 * Friction is graduated and reversible: a suspicion spike can flag, throttle
 * input, show a challenge, or block submission — in that order, capped by host
 * configuration. There is intentionally **no ban tier**: banning is a server
 * decision, and client checks are not trustworthy enough to justify it.
 *
 * @packageDocumentation
 */

import { monotonicClock, resolveEnv } from "./env.js";
import type { ClientEnv } from "./env.js";
import type { SignalDraft } from "./signals/types.js";

/** Friction tiers, ordered from least to most intrusive. */
export type FrictionAction = "flag" | "throttle_input" | "challenge" | "block_submit";

/** Ordered ladder, useful for comparisons and UI. */
export const FRICTION_ORDER = Object.freeze([
  "flag",
  "throttle_input",
  "challenge",
  "block_submit",
] as const satisfies readonly FrictionAction[]);

/** Numeric rank of an action (higher = more intrusive). */
export const frictionRank = (action: FrictionAction): number =>
  FRICTION_ORDER.indexOf(action);

/** Options for {@link FrictionController}. */
export interface FrictionConfig {
  /** Hard cap; no raise may exceed it. @default "block_submit" */
  readonly maxAction?: FrictionAction;
  /** Drop one tier after this long without a raise. @default 30_000 */
  readonly stepDownMs?: number;
  /** Ignore raises that arrive closer together than this. @default 250 */
  readonly minRaiseIntervalMs?: number;
  /** Clock injection (tests). */
  readonly now?: () => number;
  /** Called for every applied change (wire into telemetry). */
  readonly onApply?: (info: FrictionInfo) => void;
}

/** Details of one friction transition. */
export interface FrictionInfo {
  /** Tier after the change. */
  readonly action: FrictionAction;
  /** Numeric rank of {@link action}. */
  readonly level: number;
  /** Tier before the change. */
  readonly previous: FrictionAction | null;
  /** Why friction was raised. */
  readonly reason: string;
  /** `true` when the cap prevented the requested tier. */
  readonly capped: boolean;
  /** Server/client timestamp. */
  readonly at: number;
}

/** Graduated, reversible friction controller. */
export class FrictionController {
  private readonly env: ClientEnv;
  private readonly clock: () => number;
  private readonly maxLevel: number;
  private readonly stepDownMs: number;
  private readonly minRaiseIntervalMs: number;
  private readonly onApply: ((info: FrictionInfo) => void) | undefined;

  private currentAction: FrictionAction | null = null;
  private lastRaiseAt = Number.NEGATIVE_INFINITY;
  private lastChangeAt = 0;

  constructor(config: FrictionConfig = {}) {
    this.env = resolveEnv({ ...(config.now !== undefined ? { now: config.now } : {}) });
    this.clock = monotonicClock(this.env.now);
    this.maxLevel = frictionRank(config.maxAction ?? "block_submit");
    this.stepDownMs = Math.max(0, config.stepDownMs ?? 30_000);
    this.minRaiseIntervalMs = Math.max(0, config.minRaiseIntervalMs ?? 250);
    this.onApply = config.onApply;
  }

  /** Current tier, or `null` when no friction is applied. */
  get action(): FrictionAction | null {
    return this.currentAction;
  }

  /** Current tier rank (`-1` when none). */
  get level(): number {
    return this.currentAction === null ? -1 : frictionRank(this.currentAction);
  }

  /**
   * Request a friction tier.
   *
   * The applied tier is never lower than the current one, never higher than the
   * configured cap, and raises inside `minRaiseIntervalMs` are ignored.
   *
   * @returns The tier in force after this call.
   */
  raise(reason: string, requested: FrictionAction = "flag"): FrictionAction | null {
    const now = this.clock();
    if (now - this.lastRaiseAt < this.minRaiseIntervalMs) {
      return this.currentAction;
    }
    this.lastRaiseAt = now;

    const previous = this.currentAction;
    const desired = Math.max(this.level, frictionRank(requested));
    const cappedLevel = Math.min(desired, this.maxLevel);
    const capped = cappedLevel < desired;
    const next = FRICTION_ORDER[cappedLevel] ?? null;

    if (next !== null && next !== previous) {
      this.currentAction = next;
      this.lastChangeAt = now;
      this.emit({ action: next, level: cappedLevel, previous, reason, capped, at: now });
    }
    return this.currentAction;
  }

  /**
   * Re-evaluate the ladder after a quiet period.
   *
   * Steps down one tier once `stepDownMs` has elapsed since the last change.
   *
   * @returns The new tier, or `null` if nothing changed.
   */
  tick(): FrictionAction | null {
    if (this.currentAction === null) return null;
    const now = this.clock();
    if (now - this.lastChangeAt < this.stepDownMs) return null;

    const previous = this.currentAction;
    const nextLevel = frictionRank(previous) - 1;
    this.currentAction = nextLevel < 0 ? null : (FRICTION_ORDER[nextLevel] ?? null);
    this.lastChangeAt = now;
    this.lastRaiseAt = now;
    this.emit({
      action: this.currentAction ?? "flag",
      level: nextLevel,
      previous,
      reason: "cooldown",
      capped: false,
      at: now,
    });
    return this.currentAction;
  }

  /** Clear all friction immediately (e.g. after a challenge is solved). */
  reset(reason = "reset"): void {
    if (this.currentAction === null) return;
    const previous = this.currentAction;
    this.currentAction = null;
    this.lastChangeAt = this.clock();
    this.emit({ action: "flag", level: -1, previous, reason, capped: false, at: this.lastChangeAt });
  }

  /** Telemetry draft describing the current friction state. */
  toSignal(draftCode = "friction.state"): SignalDraft {
    return {
      code: draftCode,
      severity: this.currentAction === "block_submit" ? "warn" : "notice",
      detail: {
        action: this.currentAction,
        level: this.level,
        max: FRICTION_ORDER[this.maxLevel] ?? "block_submit",
      },
    };
  }

  private emit(info: FrictionInfo): void {
    try {
      this.onApply?.(info);
    } catch {
      // Host callbacks must not break input handling.
    }
  }
}
