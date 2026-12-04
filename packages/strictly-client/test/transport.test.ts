import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { connect } from "../dist/esm/index.js";
import type { Connection, OutboundFrame, SocketEvent, SocketLike } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

/** Scriptable socket double. */
class FakeSocket implements SocketLike {
  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, ((event: SocketEvent) => void)[]>();

  addEventListener(type: string, listener: (event: SocketEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.closed = true;
    this.emit("close", { code, reason });
  }

  emit(type: string, event: SocketEvent = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  lastFrame(): OutboundFrame {
    const raw = this.sent.at(-1);
    assert.ok(raw !== undefined, "no frame sent");
    return JSON.parse(raw) as OutboundFrame;
  }
}

const build = (
  overrides: Partial<Parameters<typeof connect>[0]> = {},
): {
  connection: Connection;
  sockets: FakeSocket[];
  frames: unknown[];
  events: { type: string; [key: string]: unknown }[];
  clock: FakeClock;
} => {
  const sockets: FakeSocket[] = [];
  const frames: unknown[] = [];
  const events: { type: string; [key: string]: unknown }[] = [];
  const clock = new FakeClock();
  const connection = connect({
    url: "ws://test",
    now: clock.now,
    nonce: () => "nonce-1",
    heartbeatIntervalMs: 0,
    factory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    onOpen: () => events.push({ type: "open" }),
    onFrame: (frame) => frames.push(frame),
    onClose: (info) => events.push({ type: "close", ...info }),
    onError: (error) => events.push({ type: "error", error }),
    ...overrides,
  });
  return { connection, sockets, frames, events, clock };
};

describe("connect", () => {
  it("transitions to open and reports the socket", () => {
    const { connection, sockets, events } = build();
    assert.equal(connection.state, "connecting");
    sockets[0]?.emit("open");
    assert.equal(connection.state, "open");
    assert.deepEqual(events, [{ type: "open" }]);
  });

  it("sends sequenced, timed, nonce-stamped frames", () => {
    const { connection, sockets, clock } = build();
    sockets[0]?.emit("open");

    clock.set(1_000);
    const seq = connection.send("move", { x: 2, y: 3 });
    const frame = sockets[0]?.lastFrame();

    assert.equal(seq, 1);
    assert.equal(frame?.v, 1);
    assert.equal(frame?.type, "move");
    assert.equal(frame?.seq, 1);
    assert.equal(frame?.ts, 1_000);
    assert.equal(frame?.nonce, "nonce-1");
    assert.equal(frame?.["x"], 2);
    assert.equal(connection.seq, 1);
  });

  it("does not let payload keys override envelope fields", () => {
    const { connection, sockets } = build();
    sockets[0]?.emit("open");
    connection.send("move", { v: 99, seq: 999, type: "evil" });
    const frame = sockets[0]?.lastFrame();
    assert.equal(frame?.v, 1);
    assert.equal(frame?.seq, 1);
    assert.equal(frame?.type, "move");
  });

  it("parses inbound frames and contains malformed ones", () => {
    const { sockets, frames, events } = build();
    sockets[0]?.emit("open");
    sockets[0]?.emit("message", { data: '{"type":"state","x":1}' });
    sockets[0]?.emit("message", { data: "{oops" });
    assert.deepEqual(frames, [{ type: "state", x: 1 }]);
    assert.equal(events.filter((event) => event.type === "error").length, 1);
  });

  it("reports close without reconnecting by default", () => {
    const { connection, sockets, events } = build();
    sockets[0]?.emit("open");
    sockets[0]?.emit("close", { code: 1006, reason: "network" });
    assert.equal(connection.state, "closed");
    assert.deepEqual(events.at(-1), {
      type: "close",
      code: 1006,
      reason: "network",
      willReconnect: false,
    });
  });

  it("reconnects with backoff up to maxAttempts", async () => {
    const { sockets, connection } = build({
      reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 2, maxAttempts: 2, jitter: 0 },
    });
    assert.equal(sockets.length, 1);

    sockets[0]?.emit("close", { code: 1006, reason: "drop" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sockets.length, 2);
    assert.equal(connection.reconnectAttempts, 1);

    sockets[1]?.emit("close", { code: 1006, reason: "drop" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sockets.length, 3);

    sockets[2]?.emit("close", { code: 1006, reason: "drop" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sockets.length, 3, "maxAttempts must stop retries");
    connection.close();
  });

  it("manual close does not reconnect", async () => {
    const { sockets, connection } = build({ reconnect: { enabled: true, baseDelayMs: 1 } });
    sockets[0]?.emit("open");
    connection.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(connection.state, "closed");
    assert.equal(sockets.length, 1);
  });

  it("contains socket factory failures", () => {
    const { events } = build({
      factory: () => {
        throw new Error("no network");
      },
    });
    assert.equal(events.filter((event) => event.type === "error").length, 1);
  });
});
