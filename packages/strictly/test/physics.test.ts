import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PhysicsGuard, defaultConfig } from "../dist/esm/index.js";
import type { PhysicsConfig, Vec3 } from "../dist/esm/index.js";

const config = (overrides: Partial<PhysicsConfig> = {}): PhysicsConfig => ({
  ...defaultConfig.physics,
  ...overrides,
});

const at = (x: number, y = 0, z = 0): Vec3 => ({ x, y, z });

const kinds = (findings: readonly { kind: string }[]): string[] =>
  findings.map((finding) => finding.kind);

describe("PhysicsGuard", () => {
  it("accepts a plausible move", () => {
    const guard = new PhysicsGuard(config());
    assert.deepEqual(guard.validate(null, at(0), 33), []);
    // 12 units/s max → 0.4 units per 33ms; a gentle 0.05-unit step is plausible.
    assert.deepEqual(guard.validate(at(0), at(0.05), 33), []);
  });

  it("flags excessive speed", () => {
    const guard = new PhysicsGuard(config({ maxSpeed: 12, maxSnapDistance: 1_000 }));
    guard.validate(null, at(0), 33);
    const findings = guard.validate(at(0), at(5), 33);
    assert.ok(kinds(findings).includes("speed"));
    assert.ok(findings[0] !== undefined && findings[0].observed > findings[0].limit);
  });

  it("classifies very large jumps as teleports", () => {
    const guard = new PhysicsGuard(config({ maxSnapDistance: 10 }));
    guard.validate(null, at(0), 33);
    const findings = guard.validate(at(0), at(500), 33);
    assert.ok(kinds(findings).includes("teleport"));
  });

  it("respects the speed tolerance multiplier", () => {
    const strict = new PhysicsGuard(
      config({ maxSpeed: 10, speedTolerance: 1, maxAcceleration: 10_000 }),
    );
    const lenient = new PhysicsGuard(
      config({ maxSpeed: 10, speedTolerance: 1.5, maxAcceleration: 10_000 }),
    );
    strict.validate(null, at(0), 100);
    lenient.validate(null, at(0), 100);
    // 1.2 units in 100ms = 12 u/s: above the raw limit, within 1.5x.
    assert.ok(kinds(strict.validate(at(0), at(1.2), 100)).includes("speed"));
    assert.ok(!kinds(lenient.validate(at(0), at(1.2), 100)).includes("speed"));
  });

  it("flags out-of-range tick intervals", () => {
    const guard = new PhysicsGuard(config({ minDtMs: 10, maxDtMs: 200 }));
    assert.ok(kinds(guard.validate(null, at(0), 1)).includes("dt"));
    assert.ok(kinds(guard.validate(null, at(0), 5_000)).includes("dt"));
    assert.ok(!kinds(guard.validate(null, at(0), 100)).includes("dt"));
  });

  it("flags implausible acceleration", () => {
    const guard = new PhysicsGuard(
      config({ maxAcceleration: 10, maxSpeed: 1_000, maxSnapDistance: 10_000 }),
    );
    guard.validate(null, at(0), 100);
    const findings = guard.validate(at(0), at(5), 100); // 50 u/s in one step
    assert.ok(kinds(findings).includes("acceleration"));
  });

  it("reconciles client state against a server prediction", () => {
    const guard = new PhysicsGuard(config({ maxPredictionError: 2 }));
    assert.equal(guard.reconcile(at(0), at(1), 33), null);
    const mismatch = guard.reconcile(at(0), at(10), 33);
    assert.equal(mismatch?.kind, "prediction");
    assert.equal(mismatch?.observed, 10);
  });

  it("ignores transitions without a positive dt", () => {
    const guard = new PhysicsGuard(config());
    guard.validate(null, at(0), 33);
    assert.deepEqual(guard.validate(at(0), at(100), 0), []);
  });

  it("tracks consecutive teleports and resets", () => {
    const guard = new PhysicsGuard(config({ maxSnapDistance: 5 }));
    guard.validate(null, at(0), 33);
    guard.validate(at(0), at(100), 33);
    guard.validate(at(100), at(200), 33);
    assert.equal(guard.consecutiveTeleports, 2);
    guard.reset();
    assert.equal(guard.consecutiveTeleports, 0);
  });
});
