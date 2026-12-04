/**
 * Generic authoritative-state rule chain.
 *
 * `StateGuard` compiles a list of {@link Rule}s once and evaluates them per
 * envelope. It is deliberately unopinionated about state shape; the bundled
 * rule factories cover the common cases (bounds, max delta, monotonic fields,
 * forbidden transitions, cooldowns) and hosts append their own rules.
 *
 * The pass path allocates nothing: rules return a shared frozen {@link PASS} and
 * failures are the only allocated outcomes.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "./types/primitives.js";
import type { Rule, RuleChainMode, RuleContext, RuleFail, RuleOutcome } from "./types/rules.js";
import { PASS, fail } from "./types/rules.js";

/**
 * A compiled rule chain.
 *
 * @typeParam TState - Authoritative per-session state shape.
 */
export class StateGuard<TState> {
  private readonly rules: readonly Rule<TState>[];
  private readonly mode: RuleChainMode;

  /**
   * @param rules - Rules evaluated in order. Later rules see the same context.
   * @param mode - `"first-failure"` (default, cheapest) or `"all"`.
   */
  constructor(rules: readonly Rule<TState>[], mode: RuleChainMode = "first-failure") {
    this.rules = rules.slice();
    this.mode = mode;
  }

  /**
   * Evaluate the chain against a proposed transition.
   *
   * A throwing rule is converted into a failure with code `"rule.error"` so a
   * host bug cannot abort validation or crash the socket loop.
   *
   * @returns All collected failures; empty when the transition is valid.
   */
  validate(context: RuleContext<TState>): readonly RuleFail[] {
    if (this.rules.length === 0) return EMPTY;

    let failures: RuleFail[] | null = null;
    for (const rule of this.rules) {
      let outcome: RuleOutcome;
      try {
        outcome = rule.evaluate(context);
      } catch (error) {
        outcome = fail(
          "rule.error",
          {
            rule: rule.id,
            error: error instanceof Error ? error.message : String(error),
          },
          rule.weight,
        );
      }

      if (outcome.pass === true) continue;

      const failure: RuleFail =
        rule.weight !== undefined && outcome.weight === undefined
          ? { ...outcome, weight: rule.weight }
          : outcome;
      (failures ??= []).push(failure);
      if (this.mode === "first-failure") break;
    }

    return failures ?? EMPTY;
  }

  /** Rule identifiers in evaluation order. */
  get ruleIds(): readonly string[] {
    return this.rules.map((rule) => rule.id);
  }
}

/** Shared immutable empty failure list. */
const EMPTY: readonly RuleFail[] = Object.freeze([]);

// ---------------------------------------------------------------------------
// Built-in rule factories
// ---------------------------------------------------------------------------

/**
 * Rejects values outside an inclusive numeric range.
 *
 * @example
 * ```ts
 * boundsRule("bounds.x", (s) => s.position.x, -256, 256);
 * ```
 */
export const boundsRule = <TState>(
  id: string,
  read: (state: Readonly<TState>) => number,
  min: number,
  max: number,
): Rule<TState> => ({
  id,
  description: `field must be within [${min}, ${max}]`,
  evaluate(context) {
    const value = read(context.next);
    if (!Number.isFinite(value) || value < min || value > max) {
      return fail("state.bounds", {
        rule: id,
        expected: [min, max] as readonly JsonValue[],
        actual: Number.isFinite(value) ? value : null,
      });
    }
    return PASS;
  },
});

/**
 * Rejects per-envelope changes larger than `maxDelta`.
 *
 * Useful for health, currency, ammo, or arbitrary counters. Ignored when there
 * is no previous state (first envelope).
 */
export const maxDeltaRule = <TState>(
  id: string,
  read: (state: Readonly<TState>) => number,
  maxDelta: number,
): Rule<TState> => ({
  id,
  description: `field may change by at most ${maxDelta} per envelope`,
  evaluate(context) {
    if (context.previous === null) return PASS;
    const delta = read(context.next) - read(context.previous);
    if (!Number.isFinite(delta) || Math.abs(delta) > maxDelta) {
      return fail("state.max_delta", {
        rule: id,
        expected: maxDelta,
        actual: Number.isFinite(delta) ? delta : null,
      });
    }
    return PASS;
  },
});

/** Rejects any decrease of a numeric field (e.g. match time, score). */
export const monotonicFieldRule = <TState>(
  id: string,
  read: (state: Readonly<TState>) => number,
): Rule<TState> => ({
  id,
  description: "field must not decrease",
  evaluate(context) {
    if (context.previous === null) return PASS;
    const previous = read(context.previous);
    const next = read(context.next);
    if (!(next >= previous)) {
      return fail("state.monotonic", { rule: id, expected: previous, actual: next });
    }
    return PASS;
  },
});

/**
 * Rejects explicitly forbidden state-machine transitions.
 *
 * @example
 * ```ts
 * forbiddenTransitionRule("lifecycle", (s) => s.phase, [["dead", "playing"]]);
 * ```
 */
export const forbiddenTransitionRule = <TState, TValue extends JsonValue>(
  id: string,
  read: (state: Readonly<TState>) => TValue,
  forbidden: readonly (readonly [from: TValue, to: TValue])[],
): Rule<TState> => ({
  id,
  description: "state transition must not be in the forbidden set",
  evaluate(context) {
    if (context.previous === null) return PASS;
    const previous = read(context.previous);
    const next = read(context.next);
    for (const [from, to] of forbidden) {
      if (previous === from && next === to) {
        return fail("state.forbidden_transition", {
          rule: id,
          expected: from,
          actual: next,
        });
      }
    }
    return PASS;
  },
});

/**
 * Enforces a minimum interval between actions recorded in state.
 *
 * @param readLastUsed - Reads the last-used server timestamp from state.
 * @param cooldownMs - Minimum allowed interval, in milliseconds.
 */
export const cooldownRule = <TState>(
  id: string,
  readLastUsed: (state: Readonly<TState>) => number,
  cooldownMs: number,
): Rule<TState> => ({
  id,
  description: `actions must be at least ${cooldownMs}ms apart`,
  evaluate(context) {
    if (context.previous === null) return PASS;
    const previous = readLastUsed(context.previous);
    const next = readLastUsed(context.next);
    const gap = next - previous;
    if (gap >= 0 && gap < cooldownMs) {
      return fail("state.cooldown", { rule: id, expected: cooldownMs, actual: gap });
    }
    return PASS;
  },
});
