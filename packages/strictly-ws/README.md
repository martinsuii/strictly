# @martinsuii/strictly-ws

[![npm](https://img.shields.io/npm/v/@martinsuii/strictly-ws?color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-ws)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly-ws?color=green)](../../LICENSE)

WebSocket transport guard for `@martinsuii/strictly`: everything that must be
true *before* application code sees a frame.

- Upgrade gate: Origin allow/deny, auth hook, header caps, per-IP connect rate,
  connection caps, subprotocol negotiation.
- Frame guard: byte cap **before** parse, UTF-8 validation, JSON depth/key caps,
  strict compiled schemas (unknown keys rejected, `NaN`/`Infinity` refused).
- Envelope auth: HMAC-SHA256 over canonical JSON, constant-time compare, key
  rotation via `kid`, timestamp freshness.
- Replay protection: per-stream sequence window + nonce cache.
- Heartbeats: ping/pong deadline with RTT EWMA fed back to the engine.
- Backpressure: watermarks, `critical/state/cosmetic` priorities, bounded
  queue, hard close on sustained overflow.

Zero runtime dependencies; `ws` is an **optional peer** used by the
`@martinsuii/strictly-ws/ws` binding.

## Install

```bash
npm install @martinsuii/strictly-ws
# optional, only for the ws binding:
npm install ws
```

Package page: <https://www.npmjs.com/package/@martinsuii/strictly-ws>

## Quick start

```ts
import { WebSocketServer } from "ws";
import { UpgradeGate, WsGuard, s, signedEnvelopeSchema } from "@martinsuii/strictly-ws";
import { toWsLike, wsServerOptions } from "@martinsuii/strictly-ws/ws";

const gate = new UpgradeGate({
  allowedOrigins: ["https://game.example.com"],
  authorize: (req) => verifyToken(req.headers["authorization"]),
});

const guard = new WsGuard({
  frame: {
    maxBytes: 4096,
    schema: s.union([
      signedEnvelopeSchema("move", { x: s.number(), y: s.number() }),
      signedEnvelopeSchema("telemetry", { events: s.array(s.any()) }),
    ]),
  },
  auth: { keys: { k1: process.env.STRICTLY_KEY! }, currentKid: "k1" },
  heartbeat: { intervalMs: 15_000, timeoutMs: 45_000 },
  onMessage: (frame) => handle(frame),
});

const wss = new WebSocketServer({ noServer: true, ...wsServerOptions(guard) });

server.on("upgrade", async (request, socket, head) => {
  const accepted = await gate.accept({
    url: request.url,
    origin: request.headers.origin,
    headers: request.headers,
    ip: request.socket.remoteAddress ?? null,
  });
  if (!accepted.ok) {
    socket.end(`HTTP/1.1 ${accepted.status} Forbidden\r\n\r\n`);
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => {
    guard.attach(toWsLike(ws), accepted.principal);
    ws.on("close", accepted.release);
  });
});
```

## Signing

The client signs `canonicalize(envelope without sig)` with a shared secret. The
same secret ships in the client bundle, so signatures are **deterrence and
attribution, not authentication of an untrusted party**. Pair them with replay
protection and authoritative validation.

## Pipeline

```
bytes → byte cap → UTF-8 → depth/keys → JSON.parse → schema
      → signature + freshness → sequence + nonce → onMessage
```

Failures become `WsGuardEvent`s (`frame_rejected`, `auth_rejected`, `replay`,
`heartbeat_missed`, …). Bad signatures, replays, and oversized frames close the
socket (1008/1009); schema violations of otherwise well-formed frames are
reported without closing, so hosts can decide.

## Docs

- [API reference](../../docs/api.md)
- [Threat model](../../docs/threat-model.md)

MIT
