import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SuspicionScorer, defaultConfig } from "../dist/esm/index.js";
import type { EvidenceEntry, SuspicionConfig } from "../dist/esm/index.js";

const config = (overrides: Partial<SuspicionConfig> = {}): SuspicionConfig => ({
  ...defaultConfig.suspicion,
  decayHalfLifeMs: 1_000,
  thresholds: { warn: 5, throttle: 20, review: 50, kick: 85 },
  hysteresis: 3,
  evidenceLimit: 8,
  ...overrides,
});

const entry = (code: string, weight: number): EvidenceEntry => ({
  at: 0 as EvidenceEntry["at"],
  type: "physics_violation",
  code,
  weight,
  message: code,
  detail: {},
});

describe("SuspicionScorer", () => {
  it("applies exponential decay with the configured half-life", () => {
    const scorer = new SuspicionScorer(config(), 0);
    scorer.add(40, 0);
    assert.equal(scorer.scoreAt(0), 40);
    assert.ok(Math.abs(scorer.scoreAt(1_000) - 20) < 1e-9);
    assert.ok(Math.abs(scorer.scoreAt(2_000) - 10) < 1e-9);
    assert.ok(Math.abs(scorer.scoreAt(3_000) - 5) < 1e-9);
  });

  it("does not decay when time moves backwards", () => {
    const scorer = new SuspicionScorer(config(), 1_000);
    scorer.add(30, 1_000);
    assert.equal(scorer.scoreAt(500), 30);
  });

  it("saturates at maxScore", () => {
    const scorer = new SuspicionScorer(config({ maxScore: 100 }), 0);
    scorer.add(1_000, 0);
    assert.equal(scorer.scoreAt(0), 100);
  });

  it("maps scores onto ascending verdict tiers", () => {
    const scorer = new SuspicionScorer(config(), 0);
    assert.equal(scorer.verdictAt(0), "allow");
    scorer.add(6, 0);
    assert.equal(scorer.verdictAt(0), "warn");
    scorer.add(20, 0);
    assert.equal(scorer.verdictAt(0), "throttle");
    scorer.add(30, 0);
    assert.equal(scorer.verdictAt(0), "review");
    scorer.add(40, 0);
    assert.equal(scorer.verdictAt(0), "kick");
  });

  it("applies hysteresis before de-escalating", () => {
    const scorer = new SuspicionScorer(config(), 0);
    const update = scorer.add(6, 0);
    assert.equal(update.verdict, "warn");
    assert.equal(update.escalated, true);

    // 6 * 0.5^0.1 ≈ 5.6 — above the warn boundary, so no change.
    assert.equal(scorer.refresh(100), null);

    // 6 * 0.5^3 = 0.75 — below warn - hysteresis, so de-escalate.
    const cooled = scorer.refresh(3_000);
    assert.equal(cooled?.verdict, "allow");
    assert.equal(cooled?.deescalated, true);
  });

  it("does not flap inside the hysteresis band", () => {
    const scorer = new SuspicionScorer(config(), 0);
    scorer.add(6, 0);
    // Score decays to ~4.2: below the warn threshold but inside the band.
    const refresh = scorer.refresh(500);
    assert.equal(refresh, null);
    assert.equal(scorer.verdictAt(500), "warn");
  });

  it("keeps a bounded evidence ring, newest last", () => {
    const scorer = new SuspicionScorer(config({ evidenceLimit: 4 }), 0);
    for (let i = 0; i < 10; i += 1) {
      scorer.add(1, i, entry(`code.${i}`, 1));
    }
    const evidence = scorer.explain();
    assert.equal(evidence.length, 4);
    assert.deepEqual(
      evidence.map((item) => item.code),
      ["code.6", "code.7", "code.8", "code.9"],
    );
  });

  it("resolves weights with a fallback", () => {
    const scorer = new SuspicionScorer(config(), 0);
    assert.equal(scorer.weightFor("clock_speed_anomaly"), 12);
    assert.equal(scorer.weightFor("completely.unknown"), 1);
  });

  it("resets score and evidence", () => {
    const scorer = new SuspicionScorer(config(), 0);
    scorer.add(50, 0, entry("a", 50));
    scorer.reset(10);
    assert.equal(scorer.scoreAt(10), 0);
    assert.equal(scorer.explain().length, 0);
    assert.equal(scorer.verdictAt(10), "allow");
  });

  it("snapshot exposes score, verdict and evidence", () => {
    const scorer = new SuspicionScorer(config(), 0);
    scorer.add(6, 0, entry("a", 6));
    const snapshot = scorer.snapshot(0);
    assert.equal(snapshot.score, 6);
    assert.equal(snapshot.verdict, "warn");
    assert.equal(snapshot.evidence.length, 1);
  });
});
