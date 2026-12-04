import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { HeartbeatMonitor } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

class Target {
  pings = 0;
  readonly closes: { code: number | undefined; reason: string | undefined }[] = [];
  ping(): void {
    this.pings += 1;
  }
  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
  }
}

describe("HeartbeatMonitor", () => {
  it("pings on every tick and tracks missed pings", () => {
    const clock = new FakeClock();
    const target = new Target();
    const monitor = new HeartbeatMonitor({
      target,
      now: clock.now,
      config: { intervalMs: 10, timeoutMs: 100 },
    });
    monitor.start();

    clock.advance(10);
    monitor.tick();
    clock.advance(10);
    monitor.tick();

    assert.equal(target.pings, 2);
    assert.equal(monitor.missedPings, 2);
    monitor.stop();
  });

  it("resets the miss counter and records RTT on pong", () => {
    const clock = new FakeClock();
    const target = new Target();
    const samples: number[] = [];
    const monitor = new HeartbeatMonitor({
      target,
      now: clock.now,
      config: { intervalMs: 10, timeoutMs: 100 },
      onRtt: (rtt) => samples.push(rtt),
    });
    monitor.start();

    clock.advance(10);
    monitor.tick(); // ping at t=10
    clock.advance(20);
    monitor.onPong(); // pong at t=30 → rtt 20

    assert.equal(monitor.missedPings, 0);
    assert.equal(monitor.rttMs, 20);
    assert.deepEqual(samples, [20]);
    monitor.stop();
  });

  it("smooths RTT across samples", () => {
    const clock = new FakeClock();
    const monitor = new HeartbeatMonitor({
      target: new Target(),
      now: clock.now,
      config: { intervalMs: 10, timeoutMs: 1_000 },
    });
    monitor.start();

    clock.advance(10);
    monitor.tick();
    clock.advance(10);
    monitor.onPong(); // 10ms

    clock.advance(10);
    monitor.tick();
    clock.advance(30);
    monitor.onPong(); // 30ms → EWMA 14

    assert.ok(Math.abs((monitor.rttMs ?? 0) - 14) < 1e-9);
    monitor.stop();
  });

  it("fires onTimeout once and stops when the deadline elapses", () => {
    const clock = new FakeClock();
    const target = new Target();
    const timeouts: number[] = [];
    const monitor = new HeartbeatMonitor({
      target,
      now: clock.now,
      config: { intervalMs: 10, timeoutMs: 50 },
      onTimeout: (info) => timeouts.push(info.elapsedMs),
    });
    monitor.start();

    clock.advance(60);
    monitor.tick();
    assert.equal(timeouts.length, 1);
    assert.equal(monitor.running, false);

    clock.advance(100);
    monitor.tick();
    assert.equal(timeouts.length, 1, "must not fire twice");
  });

  it("stop() is idempotent and silences ticks and pongs", () => {
    const clock = new FakeClock();
    const target = new Target();
    const monitor = new HeartbeatMonitor({
      target,
      now: clock.now,
      config: { intervalMs: 10, timeoutMs: 100 },
    });
    monitor.start();
    monitor.stop();
    monitor.stop();

    clock.advance(1_000);
    monitor.tick();
    monitor.onPong();
    assert.equal(target.pings, 0);
    assert.equal(monitor.running, false);
  });
});
