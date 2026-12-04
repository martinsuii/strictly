# WebSocket Guard (`@martinsuii/strictly-ws`)

Everything that must be true **before** your game code sees a frame. Adapter-first:
implement `WsLike` for any transport, or use the bundled `ws` binding.

## 1. Upgrade gate

```ts
const gate = new UpgradeGate({
  allowedOrigins: ["https://game.example.com", "*.example.dev"],
  deniedOrigins: ["https://bad.example.com"],
  requireOrigin: true,
  maxConnectionsTotal: 10_000,
  maxConnectionsPerIp: 16,
  maxHeaderCount: 64,
  maxHeaderBytes: 16 * 1024,
  connectRate: { capacity: 10, refillPerSecond: 1 },
  subprotocols: ["strictly.v1"],
  authorize: async (request) => {
    const token = request.headers["authorization"];
    const principal = await verifyToken(token);
    return principal === null
      ? { ok: false, reason: "invalid token" }
      : { ok: true, principal };
  },
});

const accepted = await gate.accept({
  url: request.url,
  origin: request.headers.origin,
  headers: request.headers,
  ip: request.socket.remoteAddress ?? null,
});

if (!accepted.ok) return reject(accepted.status, accepted.code);
wss.handleUpgrade(request, socket, head, (ws) => {
  guard.attach(toWsLike(ws), accepted.principal);
  ws.on("close", accepted.release);   // REQUIRED
});
```

Order: header caps → origin → subprotocol → per-IP rate → authorize → connection
caps. Rejections map to HTTP 400/403/429/500.

## 2. Frame pipeline

```
bytes → byte cap → UTF-8 → depth/keys scan → JSON.parse → schema
      → version/freshness → HMAC → sequence + nonce → onMessage
```

```ts
const Move = signedEnvelopeSchema("move", {
  x: s.number({ min: -512, max: 512 }),
  y: s.number({ min: -512, max: 512 }),
});
```

`signedEnvelopeSchema(type, payload)` includes `v`, `type`, `seq`, `ts`, `nonce`,
`kid`, `sig`, and requires all payload fields. Schemas are compiled once into
monomorphic closures; unknown keys are rejected, `NaN`/`Infinity` refused, string
lengths and enums enforced. `compileSchema` and the `s.*` builders are exported
for hand-written schemas.

Limits: `maxBytes` (default 16 KB), `maxDepth` (8), `maxKeys` (64). The byte cap is
checked **before** decoding, so oversized frames never allocate.

## 3. Signing

```ts
const wire = signEnvelope(
  { v: 1, type: "move", seq: 1, ts: Date.now(), nonce: crypto.randomUUID(), x: 1, y: 2 },
  process.env.STRICTLY_KEY!,
  "k1",
);
```

- Canonical JSON: sorted keys, no `undefined`, domain-separated prefix.
- `timingSafeEqual` comparison; `kid` enables rotation (old keys verify until
  removed).
- Freshness window (`maxClockSkewMs`, default 30 s) rejects stale/future frames.

> The key ships in the client, so signatures raise the cost of tampering and help
> attribution — they do **not** authenticate an attacker-controlled client.

## 4. Replay protection

`WsGuard` checks `seq` (per `type` stream) with a 64-bit window and `nonce` with a
TTL cache. Replays close the socket (1008) and emit `replay`.

## 5. Heartbeats

```ts
heartbeat: { intervalMs: 15_000, timeoutMs: 45_000 }
```

Ping/pong with RTT EWMA (`onRtt` → `engine.heartbeatRtt`). Timers are `unref()`'d
and cleared on close. Hosts with a game tick can call `guard.tick()` instead of
relying on the interval.

## 6. Backpressure

```ts
backpressure: {
  highWatermark: 64 * 1024,
  lowWatermark: 16 * 1024,
  hardLimit: 1024 * 1024,
  maxQueue: 512,
  maxOverflowMs: 5_000,
  closeCode: 1013,
}
```

`guard.send(priority, data)` with `critical | state | cosmetic`:

- below high watermark → immediate send,
- above it → queue, evicting `cosmetic` first,
- above hard limit or for too long → close 1013.

`guard.sendJson(priority, value)` is a convenience wrapper.

## 7. `ws` binding

```ts
import { WebSocketServer } from "ws";
import { toWsLike, wsServerOptions } from "@martinsuii/strictly-ws/ws";

const wss = new WebSocketServer({
  noServer: true,
  ...wsServerOptions(guard),   // maxPayload mirrors guard.maxBytes
});
```

`ws` is an **optional peer dependency**: adapters for uWebSockets.js, Bun or tests
only need `WsLike` (`send`, `close`, `on`, optional `bufferedAmount`, `peer`,
`ping`, `terminate`).

## 8. Events and counters

`guard.onEvent` receives `open`, `close`, `frame_rejected`, `auth_rejected`,
`replay`, `heartbeat_missed`, `backpressure_close`, `callback_error`,
`transport_error` with `{ severity, code, message, detail, at }`.

`guard.stats` exposes `messages`, `bytesIn`, `rejected`, `replayHits`,
`lastRttMs`, plus backpressure counters.

## Testing the guard

The suite covers: valid handshake, bad origin, auth rejection, connect floods,
oversized frames, malformed JSON, schema violations, cross-socket replay, missing
pong, sustained backpressure, and cleanup on disconnect (`packages/strictly-ws/test`).

Next: **[Client Telemetry](Client-Telemetry)**.
