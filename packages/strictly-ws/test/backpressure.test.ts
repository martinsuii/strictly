import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OutboundQueue, defaultBackpressureConfig } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

class Target {
  bufferedAmount = 0;
  readonly sent: (string | Uint8Array)[] = [];
  readonly closes: { code: number | undefined; reason: string | undefined }[] = [];

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
  }
}

const build = (
  overrides: Partial<typeof defaultBackpressureConfig> = {},
): { queue: OutboundQueue; target: Target; clock: FakeClock } => {
  const target = new Target();
  const clock = new FakeClock();
  const queue = new OutboundQueue(overrides, target, clock.now);
  return { queue, target, clock };
};

describe("OutboundQueue", () => {
  it("sends immediately while below the high watermark", () => {
    const { queue, target } = build();
    assert.equal(queue.send("state", "a"), "sent");
    assert.equal(queue.send("state", "b"), "sent");
    assert.deepEqual(target.sent, ["a", "b"]);
    assert.equal(queue.queued, 0);
  });

  it("queues when the transport is above the high watermark", () => {
    const { queue, target } = build({ highWatermark: 100, lowWatermark: 20 });
    target.bufferedAmount = 200;
    assert.equal(queue.send("state", "a"), "queued");
    assert.equal(queue.queued, 1);
    assert.deepEqual(target.sent, []);
  });

  it("flushes queued messages once the buffer drains below the low watermark", () => {
    const { queue, target } = build({ highWatermark: 100, lowWatermark: 20 });
    target.bufferedAmount = 200;
    queue.send("state", "a");
    queue.send("critical", "b");
    assert.equal(queue.queued, 2);

    target.bufferedAmount = 10;
    assert.equal(queue.flush(), 2);
    // Critical traffic is written first.
    assert.deepEqual(target.sent, ["b", "a"]);
    assert.equal(queue.queued, 0);
  });

  it("drops cosmetic traffic before state or critical traffic", () => {
    const { queue } = build({ highWatermark: 10, maxQueue: 2 });
    queue.send("cosmetic", "c1"); // queued: below high? buffered 0 → sent
    // Force queueing by raising buffered amount.
    const { queue: q2, target } = build({ highWatermark: 10, maxQueue: 2 });
    target.bufferedAmount = 50;
    q2.send("cosmetic", "c1");
    q2.send("state", "s1");
    assert.equal(q2.send("critical", "k1"), "queued");
    assert.equal(q2.stats.dropped, 1);
    assert.equal(q2.queued, 2);

    target.bufferedAmount = 0;
    q2.flush();
    assert.deepEqual(target.sent, ["k1", "s1"]);
  });

  it("drops the incoming message when the queue is full of critical traffic", () => {
    const { queue, target } = build({ highWatermark: 10, maxQueue: 1 });
    target.bufferedAmount = 50;
    assert.equal(queue.send("critical", "k1"), "queued");
    assert.equal(queue.send("critical", "k2"), "dropped");
    assert.equal(queue.queued, 1);
  });

  it("closes the connection after a sustained hard-limit overflow", () => {
    const { queue, target, clock } = build({
      highWatermark: 10,
      hardLimit: 100,
      maxOverflowMs: 500,
      closeCode: 1013,
    });
    target.bufferedAmount = 500;
    assert.equal(queue.send("state", "a"), "queued");
    clock.advance(499);
    assert.equal(queue.send("state", "b"), "queued");
    clock.advance(2);
    assert.equal(queue.send("state", "c"), "closed");
    assert.equal(queue.isClosed, true);
    assert.equal(target.closes[0]?.code, 1013);
    assert.equal(queue.queued, 0);
  });

  it("closes immediately when maxOverflowMs is zero", () => {
    const { queue, target } = build({ hardLimit: 10, maxOverflowMs: 0 });
    target.bufferedAmount = 11;
    assert.equal(queue.send("state", "a"), "closed");
    assert.equal(target.closes.length, 1);
  });

  it("clears the overflow timer when the buffer recovers", () => {
    const { queue, target, clock } = build({
      hardLimit: 100,
      maxOverflowMs: 500,
      highWatermark: 50,
    });
    target.bufferedAmount = 500;
    queue.send("state", "a");
    target.bufferedAmount = 0;
    queue.send("state", "b"); // resets overflowSince
    target.bufferedAmount = 500;
    clock.advance(400);
    queue.send("state", "c");
    assert.equal(queue.isClosed, false);
  });

  it("counts transport send failures as drops", () => {
    const target = new Target();
    target.send = () => {
      throw new Error("socket gone");
    };
    const queue = new OutboundQueue({}, target);
    assert.equal(queue.send("state", "a"), "dropped");
    assert.equal(queue.stats.dropped, 1);
  });
});
