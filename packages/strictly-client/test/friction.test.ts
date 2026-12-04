import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FRICTION_ORDER,
  FrictionController,
  frictionRank,
} from "../dist/esm/index.js";
import type { FrictionInfo } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const build = (
  config: Partial<ConstructorParameters<typeof FrictionController>[0]> = {},
): { controller: FrictionController; clock: FakeClock; applied: FrictionInfo[] } => {
  const clock = new FakeClock();
  const applied: FrictionInfo[] = [];
  const controller = new FrictionController({
    now: clock.now,
    minRaiseIntervalMs: 0,
    ...config,
    onApply: (info) => applied.push(info),
  });
  return { controller, clock, applied };
};

describe("FrictionController", () => {
  it("starts with no friction", () => {
    const { controller } = build();
    assert.equal(controller.action, null);
    assert.equal(controller.level, -1);
  });

  it("escalates monotonically and never de-escalates on raise", () => {
    const { controller } = build();
    assert.equal(controller.raise("a", "flag"), "flag");
    assert.equal(controller.raise("b", "flag"), "flag");
    assert.equal(controller.raise("c", "challenge"), "challenge");
    assert.equal(controller.raise("d", "throttle_input"), "challenge");
    assert.equal(controller.raise("e", "block_submit"), "block_submit");
    assert.equal(controller.level, frictionRank("block_submit"));
  });

  it("never exceeds the configured cap", () => {
    const { controller, applied } = build({ maxAction: "throttle_input" });
    assert.equal(controller.raise("spike", "block_submit"), "throttle_input");
    assert.equal(controller.level, frictionRank("throttle_input"));
    assert.equal(applied[0]?.capped, true);
  });

  it("has no ban tier", () => {
    assert.deepEqual(FRICTION_ORDER, ["flag", "throttle_input", "challenge", "block_submit"]);
  });

  it("ignores raises inside the minimum interval", () => {
    const { controller, clock } = build({ minRaiseIntervalMs: 1_000 });
    assert.equal(controller.raise("a", "flag"), "flag");
    clock.advance(10);
    assert.equal(controller.raise("b", "block_submit"), "flag");
    clock.advance(1_000);
    assert.equal(controller.raise("c", "block_submit"), "block_submit");
  });

  it("steps down one tier after the cooldown and then clears", () => {
    const { controller, clock } = build({ stepDownMs: 1_000 });
    controller.raise("x", "challenge");
    assert.equal(controller.action, "challenge");

    clock.advance(999);
    assert.equal(controller.tick(), null);

    clock.advance(2);
    assert.equal(controller.tick(), "throttle_input");
    clock.advance(1_001);
    assert.equal(controller.tick(), "flag");
    clock.advance(1_001);
    assert.equal(controller.tick(), null);
    assert.equal(controller.action, null);
  });

  it("reset clears friction immediately", () => {
    const { controller, applied } = build();
    controller.raise("x", "block_submit");
    controller.reset("challenge solved");
    assert.equal(controller.action, null);
    assert.equal(applied.at(-1)?.reason, "challenge solved");
  });

  it("produces a telemetry draft describing its state", () => {
    const { controller } = build({ maxAction: "challenge" });
    controller.raise("x", "challenge");
    const draft = controller.toSignal();
    assert.equal(draft.code, "friction.state");
    assert.equal(draft.severity, "notice");
    assert.equal(draft.detail?.["action"], "challenge");
    assert.equal(draft.detail?.["max"], "challenge");
  });

  it("contains host callback errors", () => {
    const clock = new FakeClock();
    const controller = new FrictionController({
      now: clock.now,
      minRaiseIntervalMs: 0,
      onApply: () => {
        throw new Error("telemetry broken");
      },
    });
    assert.doesNotThrow(() => controller.raise("x", "challenge"));
    assert.equal(controller.action, "challenge");
  });
});
