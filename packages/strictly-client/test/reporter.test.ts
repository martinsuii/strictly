import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  TelemetryClient,
  canonicalFrame,
} from "../dist/esm/index.js";
import type { TelemetryFrame, TelemetrySigner } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const build = (
  overrides: Partial<ConstructorParameters<typeof TelemetryClient>[0]> = {},
): {
  client: TelemetryClient;
  frames: TelemetryFrame[];
  clock: FakeClock;
} => {
  const frames: TelemetryFrame[] = [];
  const clock = new FakeClock();
  const client = new TelemetryClient({
    send: (frame) => frames.push(frame),
    now: clock.now,
    autoFlush: false,
    nonce: () => "nonce-fixed",
    ...overrides,
  });
  return { client, frames, clock };
};

describe("TelemetryClient", () => {
  it("batches records into one sequenced frame", async () => {
    const { client, frames } = build({ maxBatch: 10 });
    client.record("focus.lost", { reason: "blur" }, "notice");
    client.record("input.untrusted_event");
    client.start();

    const sent = await client.flush();
    assert.equal(sent, 2);
    assert.equal(frames.length, 1);
    assert.equal(frames[0]?.seq, 1);
    assert.equal(frames[0]?.v, 1);
    assert.equal(frames[0]?.trust, "untrusted");
    assert.equal(frames[0]?.events.length, 2);
    assert.equal(frames[0]?.events[0]?.trust, "untrusted");
    assert.equal(frames[0]?.events[1]?.code, "input.untrusted_event");
  });

  it("splits batches at maxBatch", async () => {
    const { client, frames } = build({ maxBatch: 2 });
    for (let i = 0; i < 5; i += 1) client.record(`code.${i}`);
    await client.flush();
    await client.flush();
    await client.flush();
    assert.deepEqual(
      frames.map((frame) => frame.events.length),
      [2, 2, 1],
    );
    assert.deepEqual(
      frames.map((frame) => frame.seq),
      [1, 2, 3],
    );
  });

  it("keeps timestamps monotonic even if the clock regresses", async () => {
    const { client, frames, clock } = build();
    clock.set(1_000);
    client.record("a");
    clock.set(500);
    client.record("b");
    await client.flush();
    assert.equal(frames[0]?.events[0]?.ts, 1_000);
    assert.equal(frames[0]?.events[1]?.ts, 1_000);
    assert.equal(frames[0]?.ts, 1_000);
  });

  it("bounds the queue and counts drops", async () => {
    const { client } = build({ maxQueue: 2 });
    client.record("a");
    client.record("b");
    client.record("c");
    assert.equal(client.stats.queued, 2);
    assert.equal(client.stats.dropped, 1);
    await client.flush();
    assert.equal(client.stats.sent, 2);
  });

  it("signs frames when a signer is configured", async () => {
    const signer: TelemetrySigner = {
      kid: "k1",
      sign: (canonical) => `sig:${canonical.length}`,
    };
    const { client, frames } = build({ signer });
    client.record("a");
    await client.flush();
    assert.match(frames[0]?.sig ?? "", /^sig:\d+$/);
    assert.equal(frames[0]?.kid, "k1");
  });

  it("sends unsigned when the signer fails", async () => {
    const signer: TelemetrySigner = {
      sign: () => {
        throw new Error("no key");
      },
    };
    const { client, frames } = build({ signer });
    client.record("a");
    const sent = await client.flush();
    assert.equal(sent, 1);
    assert.equal(frames[0]?.sig, undefined);
  });

  it("drops the batch when the transport throws", async () => {
    const client = new TelemetryClient({
      send: () => {
        throw new Error("socket gone");
      },
      autoFlush: false,
    });
    client.record("a");
    client.record("b");
    assert.equal(await client.flush(), 0);
    assert.equal(client.stats.dropped, 2);
    assert.equal(client.stats.queued, 0);
  });

  it("flushes warn-severity records immediately while started", async () => {
    const { client, frames } = build();
    client.start();
    client.record("tamper.native_replaced", undefined, "warn");
    await Promise.resolve();
    assert.equal(frames.length, 1);
    await client.stop();
  });

  it("canonicalFrame excludes the signature", () => {
    const frame: TelemetryFrame = {
      v: 1,
      type: "telemetry",
      seq: 1,
      ts: 10,
      nonce: "n",
      trust: "untrusted",
      events: [],
      sig: "abc",
    };
    assert.equal(canonicalFrame(frame).includes("sig"), false);
    assert.equal(JSON.parse(canonicalFrame(frame)).seq, 1);
  });

  it("stop flushes remaining records", async () => {
    const { client, frames } = build();
    client.record("a");
    client.start();
    await client.stop();
    assert.equal(frames.length, 1);
  });
});
