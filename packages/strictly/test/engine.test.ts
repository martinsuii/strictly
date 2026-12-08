import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { StrictlyEngine, boundsRule } from "../dist/esm/index.js";
import type { SessionId, StrictlyEvent } from "../dist/esm/index.js";

import { FakeClock, countType, createTestEngine, types } from "./harness.ts";
import type { TestState } from "./harness.ts";

const step = (x: number): TestState => ({ x, y: 0, z: 0 });

describe("StrictlyEngine", () => {
  it("accepts normal traffic with no violations", () => {
    const { engine, clock, events, sessionId } = createTestEngine();
    let x = 0;

    for (let seq = 1; seq <= 60; seq += 1) {
      clock.advance(33);
      x += 0.05;
      const result = engine.ingest(sessionId, {
        type: "move",
        seq,
        clientTs: clock.value,
        dtMs: 33,
        state: step(x),
      });
      assert.equal(result.accepted, true, `frame ${seq} rejected: ${String(result.reason)}`);
      assert.equal(result.verdict, "allow");
      assert.equal(result.score, 0);
      assert.equal(result.state?.x, x);
    }

    assert.deepEqual(events, []);
    assert.equal(engine.sessionCount, 1);
  });

  it("reports unknown sessions without throwing", () => {
    const engine = new StrictlyEngine<TestState>();
    const result = engine.ingest("missing" as SessionId, { type: "move" });
    assert.equal(result.accepted, false);
    assert.equal(result.reason, "unknown_session");
    assert.equal(result.violations.length, 1);
    assert.equal(result.violations[0]?.type, "session_unknown");
  });

  it("rejects replayed sequence numbers and escalates suspicion", () => {
    const { engine, clock, events, sessionId } = createTestEngine();
    clock.advance(33);
    const first = engine.ingest(sessionId, { type: "move", seq: 7, dtMs: 33 });
    assert.equal(first.accepted, true);

    clock.advance(33);
    const replay = engine.ingest(sessionId, { type: "move", seq: 7, dtMs: 33 });
    assert.equal(replay.accepted, false);
    assert.equal(replay.reason, "replay");
    assert.equal(countType(events, "sequence_replay"), 1);
    assert.equal(replay.verdict, "warn");
    assert.ok(replay.score >= 10);
  });

  it("detects nonce reuse across frames", () => {
    const { engine, clock, sessionId } = createTestEngine();
    const first = engine.ingest(sessionId, { type: "move", nonce: "n-1" });
    assert.equal(first.accepted, true);
    clock.advance(10);
    const reused = engine.ingest(sessionId, { type: "move", nonce: "n-1" });
    assert.equal(reused.accepted, false);
    assert.equal(reused.reason, "replay");
    assert.equal(reused.violations[0]?.type, "nonce_reused");
    // The raw nonce must never appear in the event payload.
    assert.equal(JSON.stringify(reused.violations).includes("n-1"), false);
  });

  it("throttles after the rate bucket is exhausted", () => {
    const { engine, clock, sessionId } = createTestEngine({
      config: {
        rate: {
          buckets: { chat: { capacity: 2, refillPerSecond: 0 } },
          defaultBucket: { capacity: 2, refillPerSecond: 0 },
        },
      },
    });

    assert.equal(engine.ingest(sessionId, { type: "chat" }).accepted, true);
    assert.equal(engine.ingest(sessionId, { type: "chat" }).accepted, true);
    clock.advance(1);
    const limited = engine.ingest(sessionId, { type: "chat" });
    assert.equal(limited.accepted, false);
    assert.equal(limited.reason, "rate_limited");
    assert.ok(limited.throttledUntil !== undefined);
    assert.ok(limited.throttledUntil > clock.value);
    assert.equal(limited.violations[0]?.type, "rate_exceeded");
  });

  it("turns a sustained 2x client clock into a clock anomaly verdict", () => {
    const { engine, clock, events, sessionId } = createTestEngine({
      config: { clock: { minSpeedSamples: 2, jitterSigmaFloorMs: 1 } },
    });
    let clientTs = 0;
    engine.ingest(sessionId, { type: "move", clientTs });

    let rejected = false;
    for (let i = 0; i < 8; i += 1) {
      clock.advance(100);
      clientTs += 200;
      const result = engine.ingest(sessionId, { type: "move", clientTs });
      if (!result.accepted && result.reason === "clock_anomaly") rejected = true;
    }

    assert.ok(rejected, "expected a clock_anomaly rejection");
    assert.ok(countType(events, "clock_speed_anomaly") >= 1);
  });

  it("rejects implausible physics and keeps the last good state", () => {
    const { engine, clock, events, sessionId } = createTestEngine();
    const initial = engine.ingest(sessionId, {
      type: "move",
      seq: 1,
      dtMs: 33,
      state: step(0),
    });
    assert.equal(initial.accepted, true);

    clock.advance(33);
    const teleport = engine.ingest(sessionId, {
      type: "move",
      seq: 2,
      dtMs: 33,
      state: step(5),
    });
    assert.equal(teleport.accepted, false);
    assert.equal(teleport.reason, "physics_violation");
    assert.ok(countType(events, "physics_violation") >= 1);

    const snapshot = engine.snapshot(sessionId);
    assert.equal(snapshot?.state?.x, 0, "rejected state must not be applied");
  });

  it("applies host rules to proposed state", () => {
    const { engine, clock, sessionId } = createTestEngine({
      rules: [boundsRule("x.bounds", (state: TestState) => state.x, -1, 1)],
      // Keep the physics model out of the way so the rule is what rejects.
      config: {
        physics: { maxSpeed: 10_000, maxAcceleration: 10_000_000, maxSnapDistance: 10_000 },
      },
    });

    clock.advance(33);
    assert.equal(
      engine.ingest(sessionId, { type: "move", dtMs: 33, state: step(0.5) }).accepted,
      true,
    );
    clock.advance(33);
    const outOfBounds = engine.ingest(sessionId, {
      type: "move",
      dtMs: 33,
      state: step(9),
    });
    assert.equal(outOfBounds.accepted, false);
    assert.equal(outOfBounds.reason, "state_violation");
    assert.equal(outOfBounds.violations[0]?.type, "state_violation");
  });

  it("caps client telemetry so it can never reach the kick tier", () => {
    const { engine, sessionId } = createTestEngine();
    for (let i = 0; i < 50; i += 1) {
      engine.recordSignal(sessionId, {
        code: "input.synthetic",
        weight: 100,
        detail: { index: i },
      });
    }
    const snapshot = engine.snapshot(sessionId);
    assert.ok(snapshot !== null);
    assert.equal(snapshot.verdict, "review");
    assert.ok(snapshot.score < engine.configView.suspicion.thresholds.kick);
    assert.ok(snapshot.evidence.every((item) => item.type === "input_jitter"));
  });

  it("marks telemetry events as client-sourced", () => {
    const { engine, events, sessionId } = createTestEngine();
    engine.recordSignal(sessionId, { code: "visibility.hidden" });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.source, "client");
    assert.equal(events[0]?.type, "input_jitter");
  });

  it("exposes a serialisable session snapshot", () => {
    const { engine, clock, sessionId } = createTestEngine();
    clock.advance(33);
    engine.ingest(sessionId, { type: "move", seq: 3, nonce: "n", state: step(0) });
    engine.heartbeatRtt(sessionId, 80);

    const snapshot = engine.snapshot(sessionId);
    assert.ok(snapshot !== null);
    assert.equal(snapshot.sessionId, sessionId);
    assert.equal(snapshot.streams[0]?.watermark, 3);
    assert.equal(snapshot.rate[0]?.key, "move");
    assert.equal(snapshot.rttMs, 80);
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot)).sessionId, sessionId);
  });

  it("assigns monotonically increasing event ids", () => {
    const { engine, clock, sessionId } = createTestEngine();
    for (let i = 0; i < 3; i += 1) {
      clock.advance(33);
      engine.ingest(sessionId, { type: "move", seq: 1 }); // replay every time
    }
    const ids = engine.recent().map((event: StrictlyEvent) => Number(event.id));
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
    assert.equal(new Set(ids).size, ids.length);
  });

  it("closes sessions and frees their state", () => {
    const { engine, sessionId } = createTestEngine();
    assert.equal(engine.hasSession(sessionId), true);
    assert.equal(engine.closeSession(sessionId), true);
    assert.equal(engine.hasSession(sessionId), false);
    assert.equal(engine.snapshot(sessionId), null);
    assert.equal(engine.sessionCount, 0);
  });

  it("sweeps idle sessions and emits eviction events", () => {
    const { engine, clock, events, sessionId } = createTestEngine({
      config: { sessions: { idleTtlMs: 100, sweepBudget: 10 } },
    });
    clock.advance(500);
    const evicted = engine.sweep();
    assert.deepEqual(evicted, [sessionId]);
    assert.equal(countType(events, "session_evicted"), 1);
    assert.equal(engine.sessionCount, 0);
  });

  it("disposes cleanly and rejects use afterwards", () => {
    const { engine } = createTestEngine();
    engine.dispose();
    engine.dispose();
    assert.throws(() => engine.createSession(), /disposed/);
  });

  it("keeps working after an event sink throws", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine<TestState>({
      now: clock.now,
      sink: () => {
        throw new Error("sink exploded");
      },
    });
    const sessionId = engine.createSession();
    clock.advance(33);
    const result = engine.ingest(sessionId, { type: "move", seq: 1 });
    assert.equal(result.accepted, true);
    assert.ok(types(result.violations).length === 0);
  });

  it("accepts server-observed evidence without the client clamp", () => {
    const { engine, sessionId } = createTestEngine();
    const event = engine.reportServerEvidence(sessionId, {
      code: "mirage.hit",
      weight: 50,
      detail: { decoyId: "mirage:1" },
      message: "shot a decoy",
    });

    assert.ok(event !== null);
    assert.equal(event.type, "server_evidence");
    assert.equal(event.source, "server");
    assert.equal(event.code, "mirage.hit");
    assert.equal(event.detail["decoyId"], "mirage:1");

    const snapshot = engine.snapshot(sessionId);
    assert.equal(snapshot?.score, 50);
    assert.equal(snapshot?.verdict, "review");
  });

  it("returns null for server evidence on an unknown session", () => {
    const engine = new StrictlyEngine<TestState>();
    assert.equal(
      engine.reportServerEvidence("missing" as SessionId, { code: "x", weight: 1 }),
      null,
    );
  });
});
