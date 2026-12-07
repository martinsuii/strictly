import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { StrictlyEngine } from "@martinsuii/strictly";
import type { SessionId } from "@martinsuii/strictly";
import {
  OverwatchMonitor,
  attachOverwatch,
} from "../dist/esm/index.js";
import type { MatchSample, OverwatchEvent } from "../dist/esm/index.js";

class FakeClock {
  private current = 10_000;
  readonly now = (): number => this.current;
  advance(delta: number): this {
    this.current += delta;
    return this;
  }
}

const win = (performance: number): MatchSample => ({ outcome: "win", performance });
const loss = (performance: number): MatchSample => ({ outcome: "loss", performance });

const mediocre = [
  loss(38),
  loss(42),
  loss(40),
  loss(39),
  win(41),
  loss(37),
  loss(43),
  loss(40),
  win(39),
  loss(41),
];
const elite = [win(95), win(97), win(96), win(98), win(99)];

describe("overwatch + core engine", () => {
  it("forwards signals into the engine as untrusted telemetry", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine({ now: clock.now });
    const sessionId = engine.createSession();

    const events: OverwatchEvent[] = [];
    const overwatch = new OverwatchMonitor({
      engine,
      now: clock.now,
      sessionFor: () => sessionId,
      sink: (event) => events.push(event),
    });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", sample);
    }

    assert.equal(events.filter((event) => event.type === "overwatch.signal").length, 1);

    const snapshot = engine.snapshot(sessionId);
    assert.ok(snapshot !== null);
    assert.ok(snapshot.score > 0, "engine must receive the evidence");
    assert.ok(
      snapshot.verdict === "warn" || snapshot.verdict === "throttle" || snapshot.verdict === "review",
      `behavioural evidence must not be able to kick (got ${snapshot.verdict})`,
    );

    const forwarded = engine.recent().filter((event) => event.code.startsWith("overwatch."));
    assert.ok(forwarded.length >= 1);
    assert.ok(forwarded.every((event) => event.source === "client"));
  });

  it("respects forwardToEngine: false", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine({ now: clock.now });
    const sessionId = engine.createSession();

    const overwatch = new OverwatchMonitor({
      engine,
      now: clock.now,
      forwardToEngine: false,
      sessionFor: () => sessionId,
    });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", sample);
    }

    assert.equal(engine.recent().filter((e) => e.code.startsWith("overwatch.")).length, 0);
    assert.equal(engine.snapshot(sessionId)?.score, 0);
  });

  it("does not forward when no session is mapped", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine({ now: clock.now });
    engine.createSession();

    const overwatch = new OverwatchMonitor({
      engine,
      now: clock.now,
      sessionFor: () => null,
    });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("anonymous", sample);
    }
    assert.equal(engine.recent().filter((e) => e.code.startsWith("overwatch.")).length, 0);
  });

  it("attach() wires an existing monitor and detach() stops forwarding", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine({ now: clock.now });
    const sessionId = engine.createSession();

    const overwatch = new OverwatchMonitor({ now: clock.now });
    const detach = overwatch.attach(engine, { sessionFor: () => sessionId });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", sample);
    }
    assert.ok((engine.snapshot(sessionId)?.score ?? 0) > 0);

    detach();
    detach(); // idempotent
    overwatch.acknowledge("player-1");
    const before = engine.recent().filter((event) => event.code.startsWith("overwatch.")).length;
    for (let i = 0; i < 3; i += 1) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", win(99));
    }
    const after = engine.recent().filter((event) => event.code.startsWith("overwatch.")).length;
    assert.equal(after, before, "detached monitor must not forward new evidence");
  });

  it("attachOverwatch() is a one-liner integration", () => {
    const clock = new FakeClock();
    const engine = new StrictlyEngine({ now: clock.now });
    const sessionId = engine.createSession();

    const overwatch = attachOverwatch(engine, {
      now: clock.now,
      sessionFor: () => sessionId,
    });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", sample);
    }
    assert.ok(overwatch.assess("player-1")?.latched);
    assert.ok((engine.snapshot(sessionId)?.score ?? 0) > 0);
  });

  it("accepts a structural engine host for tests", () => {
    const calls: { sessionId: SessionId; code: string }[] = [];
    const clock = new FakeClock();
    const overwatch = new OverwatchMonitor({
      now: clock.now,
      engine: {
        recordSignal: (sessionId, signal) => {
          calls.push({ sessionId, code: signal.code });
          return null;
        },
      },
      sessionFor: () => "session-1" as SessionId,
    });

    for (const sample of [...mediocre, ...elite]) {
      clock.advance(1_000);
      overwatch.recordMatch("player-1", sample);
    }

    assert.ok(calls.length >= 1);
    assert.ok(calls.every((call) => call.sessionId === "session-1"));
    assert.ok(calls.some((call) => call.code.startsWith("overwatch.")));
  });
});
