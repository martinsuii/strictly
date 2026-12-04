import assert from "node:assert/strict";
import { once } from "node:events";
import { after, describe, it } from "node:test";

import { WebSocket, WebSocketServer } from "ws";

import { WsGuard, signEnvelope, signedEnvelopeSchema } from "../dist/esm/index.js";

const secret = "integration-secret";
const schema = signedEnvelopeSchema("ping", {});

const servers: WebSocketServer[] = [];

after(() => {
  for (const server of servers) {
    for (const client of server.clients) client.terminate();
    server.close();
  }
});

/** Start a guarded `ws` server and return its URL plus the guard. */
const startServer = async (
  options: Partial<ConstructorParameters<typeof WsGuard>[0]> = {},
): Promise<{ url: string; guard: WsGuard; server: WebSocketServer }> => {
  const server = new WebSocketServer({ port: 0 });
  servers.push(server);
  const guard = new WsGuard({ heartbeat: false, ...options });
  server.on("connection", (socket) => {
    guard.attach(socket);
  });
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a TCP address");
  }
  return { url: `ws://127.0.0.1:${address.port}`, guard, server };
};

const signed = (seq: number, nonce = `n-${seq}`): string =>
  JSON.stringify(
    signEnvelope({ v: 1, type: "ping", seq, ts: Date.now(), nonce }, secret, "k1"),
  );

const waitForClose = async (socket: WebSocket): Promise<number> => {
  const [code] = (await once(socket, "close")) as [number, Buffer];
  return code;
};

describe("strictly-ws integration with the ws package", () => {
  it("accepts a signed frame and rejects a replay over a real socket", async () => {
    const received: number[] = [];
    const { url, guard } = await startServer({
      frame: { schema },
      auth: { keys: { k1: secret }, currentKid: "k1" },
      onMessage: (value) => {
        received.push((value as { seq: number }).seq);
      },
    });

    const client = new WebSocket(url);
    await once(client, "open");
    client.send(signed(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(received, [1]);

    client.send(signed(1, "n-duplicate"));
    const code = await waitForClose(client);
    assert.equal(code, 1008);
    assert.equal(guard.stats.replayHits, 1);
    guard.dispose();
  });

  it("closes the socket on an oversized frame", async () => {
    const { url, guard } = await startServer({ frame: { maxBytes: 128 } });
    const client = new WebSocket(url);
    await once(client, "open");
    client.send("x".repeat(1024));
    const code = await waitForClose(client);
    assert.equal(code, 1009);
    guard.dispose();
  });

  it("closes the socket when the heartbeat deadline elapses", async () => {
    const { url, guard } = await startServer({
      heartbeat: { intervalMs: 20, timeoutMs: 60 },
    });
    const client = new WebSocket(url, { autoPong: false });
    await once(client, "open");
    // An unresponsive client is terminated by the server's heartbeat.
    const code = await waitForClose(client);
    assert.ok(code === 1006 || code === 1001);
    guard.dispose();
  });

  it("cleans up connection state on close", async () => {
    const { url, guard } = await startServer();
    const client = new WebSocket(url);
    await once(client, "open");
    assert.equal(guard.attached, true);
    client.close();
    await waitForClose(client);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(guard.attached, false);
    guard.dispose();
  });
});
