import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { WsGuard, s, signEnvelope, signedEnvelopeSchema } from "../dist/esm/index.js";
import type { WsGuardEvent, WsGuardOptions } from "../dist/esm/index.js";

import { FakeClock, MockSocket } from "./harness.ts";

const secret = "guard-test-secret";
const schema = signedEnvelopeSchema("move", {
  x: s.number({ min: -100, max: 100 }),
});

/** Envelope shape for tests that disable authentication. */
const unsignedSchema = s.object({
  v: s.literal(1),
  type: s.literal("move"),
  seq: s.number({ integer: true, min: 0 }),
  ts: s.number(),
  nonce: s.string({ maxLength: 64 }),
  x: s.number({ min: -100, max: 100 }),
});

const frame = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify(
    signEnvelope(
      { v: 1, type: "move", seq: 1, ts: 0, nonce: "n1", x: 0, ...overrides },
      secret,
      "k1",
    ),
  );

const build = (
  overrides: Partial<WsGuardOptions> = {},
): {
  guard: WsGuard;
  socket: MockSocket;
  clock: FakeClock;
  events: WsGuardEvent[];
  messages: { value: unknown; bytes: number; principal: string | null }[];
} => {
  const clock = new FakeClock();
  const events: WsGuardEvent[] = [];
  const messages: { value: unknown; bytes: number; principal: string | null }[] = [];
  const guard = new WsGuard({
    now: clock.now,
    frame: { schema },
    auth: { keys: { k1: secret }, currentKid: "k1", maxClockSkewMs: 10_000 },
    heartbeat: { intervalMs: 10, timeoutMs: 100 },
    ...overrides,
    onMessage: (value, context) => {
      messages.push({
        value,
        bytes: context.bytes,
        principal: context.principal?.id ?? null,
      });
    },
    onEvent: (event) => events.push(event),
  });
  const socket = new MockSocket();
  return { guard, socket, clock, events, messages };
};

describe("WsGuard", () => {
  it("delivers a valid signed frame to the message callback", () => {
    const { guard, socket, messages } = build();
    guard.attach(socket, { id: "player-1" });
    socket.receive(frame());

    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.principal, "player-1");
    assert.ok((messages[0]?.bytes ?? 0) > 0);
    assert.equal(guard.stats.messages, 1);
    guard.dispose();
  });

  it("closes on a bad signature", () => {
    const { guard, socket, messages } = build();
    guard.attach(socket);
    const tampered = JSON.stringify({ ...JSON.parse(frame()), x: 50 });
    socket.receive(tampered);

    assert.equal(messages.length, 0);
    assert.equal(socket.closes[0]?.code, 1008);
    assert.ok(guard.stats.rejected >= 1);
    guard.dispose();
  });

  it("closes on a replayed sequence number", () => {
    const { guard, socket, messages } = build({ frame: { schema } });
    guard.attach(socket);
    socket.receive(frame({ nonce: "a" }));
    socket.receive(frame({ nonce: "b", ts: 1 }));

    assert.equal(messages.length, 1);
    assert.equal(socket.closes[0]?.code, 1008);
    assert.equal(socket.closes[0]?.reason, "replay");
    assert.equal(guard.stats.replayHits, 1);
    guard.dispose();
  });

  it("closes on a reused nonce", () => {
    const { guard, socket } = build();
    guard.attach(socket);
    socket.receive(frame({ seq: 1 }));
    socket.receive(frame({ seq: 2, nonce: "n1" }));

    assert.equal(socket.closes[0]?.reason, "replay");
    guard.dispose();
  });

  it("closes with 1009 on an oversized frame", () => {
    const { guard, socket } = build({ frame: { schema, maxBytes: 64 } });
    guard.attach(socket);
    socket.receive("x".repeat(65));

    assert.equal(socket.closes[0]?.code, 1009);
    guard.dispose();
  });

  it("rejects malformed JSON but keeps the connection open", () => {
    const { guard, socket, events } = build();
    guard.attach(socket);
    socket.receive("{not json");

    assert.equal(socket.closes.length, 0);
    assert.ok(events.some((event) => event.type === "frame_rejected"));
    guard.dispose();
  });

  it("rejects schema violations with a path", () => {
    const { guard, socket, events } = build();
    guard.attach(socket);
    socket.receive(frame({ x: 500 }));

    const rejection = events.find((event) => event.type === "frame_rejected");
    assert.ok(rejection !== undefined);
    assert.equal(rejection?.code, "schema_violation");
    assert.equal(socket.closes.length, 0);
    guard.dispose();
  });

  it("closes when the heartbeat deadline elapses", () => {
    const { guard, socket, clock, events } = build();
    guard.attach(socket);

    clock.advance(200);
    guard.tick();

    assert.equal(socket.terminated, 1);
    assert.ok(events.some((event) => event.type === "heartbeat_missed"));
    guard.dispose();
  });

  it("queues outbound frames under backpressure and flushes on tick", () => {
    const { guard, socket } = build({
      backpressure: { highWatermark: 100, lowWatermark: 10 },
    });
    guard.attach(socket);

    socket.bufferedAmount = 50;
    assert.equal(guard.send("state", "a"), "sent");
    socket.bufferedAmount = 200;
    assert.equal(guard.sendJson("state", { x: 1 }), "queued");

    socket.bufferedAmount = 0;
    guard.tick();
    assert.equal(socket.sent.length, 2);
    guard.dispose();
  });

  it("contains throwing message handlers", () => {
    const clock = new FakeClock();
    const events: WsGuardEvent[] = [];
    const guard = new WsGuard({
      now: clock.now,
      frame: { schema: unsignedSchema },
      heartbeat: false,
      auth: null,
      onMessage: () => {
        throw new Error("handler bug");
      },
      onEvent: (event) => events.push(event),
    });
    const socket = new MockSocket();
    guard.attach(socket);

    assert.doesNotThrow(() => socket.receive(JSON.stringify({ v: 1, type: "move", seq: 1, ts: 0, nonce: "x", x: 0 })));
    assert.ok(events.some((event) => event.type === "callback_error"));
    guard.dispose();
  });

  it("stops processing after detach and reports close", () => {
    const { guard, socket, messages, events } = build();
    let closed = 0;
    const guard2 = new WsGuard({
      now: () => 0,
      frame: { schema: unsignedSchema },
      auth: null,
      heartbeat: false,
      onMessage: () => {
        messages.push({ value: null, bytes: 0, principal: null });
      },
      onEvent: (event) => events.push(event),
      onClose: () => {
        closed += 1;
      },
    });
    const detach = guard2.attach(socket);
    detach();
    socket.receive(JSON.stringify({ v: 1, type: "move", seq: 1, ts: 0, nonce: "x", x: 0 }));
    assert.equal(messages.length, 0);

    const detach2 = guard2.attach(socket);
    socket.receiveClose();
    assert.equal(closed, 1);
    assert.equal(guard2.attached, false);
    detach2();
    guard.dispose();
    guard2.dispose();
  });

  it("reports transport errors without closing", () => {
    const { guard, socket, events } = build();
    guard.attach(socket);
    socket.receiveError(new Error("ECONNRESET"));
    assert.ok(events.some((event) => event.type === "transport_error"));
    assert.equal(socket.closes.length, 0);
    guard.dispose();
  });
});
