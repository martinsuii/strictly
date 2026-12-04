/**
 * Declarative validation rules for authoritative state transitions.
 *
 * Rules are pure functions of `(previous, next, dt)` and return a
 * {@link RuleOutcome}. Compile a chain once at construction; evaluation is
 * allocation-free while rules pass.
 *
 * @packageDocumentation
 */

import type { JsonObject, Milliseconds, SessionId } from "./primitives.js";

/** Immutable context handed to every rule. */
export interface RuleContext<TState> {
  /** Session being validated. */
  readonly sessionId: SessionId;
  /** Server timestamp of this validation. */
  readonly at: Milliseconds;
  /** Last accepted state, or `null` for the first envelope of a session. */
  readonly previous: Readonly<TState> | null;
  /** Proposed state from the inbound envelope. */
  readonly next: Readonly<TState>;
  /** Server-observed time delta since the previous envelope. */
  readonly dtMs: number;
}

/** A successful rule evaluation. */
export interface RulePass {
  readonly pass: true;
}

/** A failed rule evaluation. */
export interface RuleFail {
  readonly pass: false;
  /** Stable sub-code, e.g. `"state.forbidden_transition"`. */
  readonly code: string;
  /** Structured, JSON-serialisable evidence for logs and dashboards. */
  readonly detail: JsonObject;
  /** Override the configured suspicion weight for this failure. */
  readonly weight?: number;
}

/** Outcome of one rule evaluation. */
export type RuleOutcome = RulePass | RuleFail;

/**
 * A single authoritative validation rule.
 *
 * @typeParam TState - Authoritative per-session state shape.
 */
export interface Rule<TState> {
  /** Unique, stable identifier used in events and tests. */
  readonly id: string;
  /** Optional per-rule weight override; falls back to the engine config. */
  readonly weight?: number;
  /** Optional short description surfaced in `explain()`. */
  readonly description?: string;
  /** Pure evaluation. Must not throw; return a {@link RuleFail} instead. */
  evaluate(context: RuleContext<TState>): RuleOutcome;
}

/** How a chain responds to failures. */
export type RuleChainMode =
  /** Run every rule and report all failures (useful for diagnostics). */
  | "all"
  /** Stop at the first failure (cheapest; default). */
  | "first-failure";

/** Shared frozen pass value so passing costs zero allocations. */
export const PASS: RulePass = Object.freeze({ pass: true });

/**
 * Build a {@link RuleFail} outcome.
 *
 * @param code - Stable sub-code for the failure.
 * @param detail - Structured evidence.
 * @param weight - Optional suspicion weight override.
 */
export const fail = (code: string, detail: JsonObject = {}, weight?: number): RuleFail =>
  weight === undefined
    ? { pass: false, code, detail }
    : { pass: false, code, detail, weight };
