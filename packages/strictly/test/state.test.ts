import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PASS,
  StateGuard,
  boundsRule,
  cooldownRule,
  fail,
  forbiddenTransitionRule,
  maxDeltaRule,
  monotonicFieldRule,
} from "../dist/esm/index.js";
import type { Rule, RuleContext } from "../dist/esm/index.js";

interface TestState {
  position: { x: number; y: number };
  health: number;
  phase: "lobby" | "playing" | "dead";
  lastActionAt: number;
}

const state = (overrides: Partial<TestState> = {}): TestState => ({
  position: { x: 0, y: 0 },
  health: 100,
  phase: "playing",
  lastActionAt: 0,
  ...overrides,
});

const context = (
  previous: TestState | null,
  next: TestState,
  dtMs = 33,
): RuleContext<TestState> => ({
  sessionId: "s" as RuleContext<TestState>["sessionId"],
  at: 1_000 as RuleContext<TestState>["at"],
  previous,
  next,
  dtMs,
});

describe("StateGuard and built-in rules", () => {
  it("passes a valid transition with zero failures", () => {
    const guard = new StateGuard<TestState>([
      boundsRule("bounds.x", (s) => s.position.x, -10, 10),
      maxDeltaRule("health.delta", (s) => s.health, 10),
      monotonicFieldRule("time", (s) => s.lastActionAt),
    ]);
    assert.deepEqual(guard.validate(context(state(), state({ position: { x: 1, y: 0 } }))), []);
  });

  it("rejects out-of-bounds values", () => {
    const guard = new StateGuard<TestState>([
      boundsRule("bounds.x", (s) => s.position.x, -10, 10),
    ]);
    const failures = guard.validate(context(state(), state({ position: { x: 99, y: 0 } })));
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.code, "state.bounds");
    assert.equal(failures[0]?.detail["rule"], "bounds.x");
  });

  it("skips delta rules on the first envelope", () => {
    const guard = new StateGuard<TestState>([maxDeltaRule("health.delta", (s) => s.health, 1)]);
    assert.deepEqual(guard.validate(context(null, state({ health: 1 }))), []);
  });

  it("rejects deltas above the allowed maximum", () => {
    const guard = new StateGuard<TestState>([maxDeltaRule("health.delta", (s) => s.health, 5)]);
    const failures = guard.validate(context(state({ health: 100 }), state({ health: 90 })));
    assert.equal(failures[0]?.code, "state.max_delta");
    assert.equal(failures[0]?.detail["actual"], -10);
  });

  it("rejects monotonicity violations", () => {
    const guard = new StateGuard<TestState>([monotonicFieldRule("time", (s) => s.lastActionAt)]);
    const failures = guard.validate(
      context(state({ lastActionAt: 500 }), state({ lastActionAt: 400 })),
    );
    assert.equal(failures[0]?.code, "state.monotonic");
  });

  it("rejects forbidden transitions and allows others", () => {
    const guard = new StateGuard<TestState>([
      forbiddenTransitionRule("lifecycle", (s) => s.phase, [["dead", "playing"]]),
    ]);
    assert.equal(
      guard.validate(context(state({ phase: "dead" }), state({ phase: "playing" })))[0]?.code,
      "state.forbidden_transition",
    );
    assert.deepEqual(
      guard.validate(context(state({ phase: "playing" }), state({ phase: "dead" }))),
      [],
    );
  });

  it("enforces cooldowns", () => {
    const guard = new StateGuard<TestState>([
      cooldownRule("action.cooldown", (s) => s.lastActionAt, 1_000),
    ]);
    assert.equal(
      guard.validate(context(state({ lastActionAt: 1_000 }), state({ lastActionAt: 1_500 })))[0]
        ?.code,
      "state.cooldown",
    );
    assert.deepEqual(
      guard.validate(context(state({ lastActionAt: 1_000 }), state({ lastActionAt: 2_500 }))),
      [],
    );
  });

  it("stops at the first failure by default and collects all in 'all' mode", () => {
    const rules: Rule<TestState>[] = [
      { id: "a", evaluate: () => fail("rule.a", {}) },
      { id: "b", evaluate: () => fail("rule.b", {}) },
    ];
    assert.equal(new StateGuard<TestState>(rules).validate(context(state(), state())).length, 1);
    assert.equal(
      new StateGuard<TestState>(rules, "all").validate(context(state(), state())).length,
      2,
    );
  });

  it("contains throwing rules instead of propagating", () => {
    const guard = new StateGuard<TestState>([
      {
        id: "boom",
        evaluate: () => {
          throw new Error("host bug");
        },
      },
    ]);
    const failures = guard.validate(context(state(), state()));
    assert.equal(failures[0]?.code, "rule.error");
    assert.equal(failures[0]?.detail["rule"], "boom");
  });

  it("applies per-rule weight overrides", () => {
    const guard = new StateGuard<TestState>([
      { id: "weighted", weight: 7, evaluate: () => fail("rule.weighted", {}) },
    ]);
    assert.equal(guard.validate(context(state(), state()))[0]?.weight, 7);
  });

  it("reports rule ids in evaluation order", () => {
    const guard = new StateGuard<TestState>([
      { id: "first", evaluate: () => PASS },
      { id: "second", evaluate: () => PASS },
    ]);
    assert.deepEqual(guard.ruleIds, ["first", "second"]);
  });
});
