# Getting Started

## Requirements

- **Runtime:** Node **>= 20.11** for the published packages.
- **Development:** Node **>= 22.6** (tests run TypeScript directly via type
  stripping), npm 10+.
- **Browser:** any modern evergreen browser for `strictly-client` (Web Crypto
  recommended for signing).

## Install

```bash
npm install @martinsuii/strictly @martinsuii/strictly-ws @martinsuii/strictly-client
# optional, only if you use the ws binding:
npm install ws
```

## Your first authoritative session

```ts
import { StrictlyEngine } from "@martinsuii/strictly";

interface Player {
  x: number;
  y: number;
  z: number;
}

const engine = new StrictlyEngine<Player>({
  now: () => Date.now(),                     // inject a monotonic clock in prod
  physics: { positionOf: (s) => s },
  config: {
    physics: { maxSpeed: 12 },
    clock: { minSpeedSamples: 4 },
  },
});

engine.on((event) => {
  metrics.increment(`strictly.${event.type}`);
  if (event.severity === "critical") logger.warn(event);
});

const sessionId = engine.createSession({ principalId: "player-1" as never });
```

Feed it one envelope per inbound message:

```ts
const result = engine.ingest(sessionId, {
  type: "move",                 // rate-limit action class
  seq: nextSeq++,               // per-stream monotonic
  clientTs: Date.now(),         // same epoch as previous samples
  nonce: crypto.randomUUID(),   // single use
  state: { x, y, z },           // proposed authoritative state
});

if (!result.accepted) {
  // result.reason: "replay" | "rate_limited" | "clock_anomaly" | "physics_violation" | ...
  socket.close(1008, result.reason ?? "rejected");
}
```

## Add the transport guard

The WS guard does the cheap, dangerous work before your code sees a frame:

```ts
import { WsGuard, s, signedEnvelopeSchema } from "@martinsuii/strictly-ws";

const guard = new WsGuard({
  frame: {
    maxBytes: 4096,
    schema: signedEnvelopeSchema("move", {
      x: s.number({ min: -512, max: 512 }),
      y: s.number({ min: -512, max: 512 }),
    }),
  },
  auth: { keys: { k1: process.env.STRICTLY_KEY! }, currentKid: "k1" },
  heartbeat: { intervalMs: 15_000, timeoutMs: 45_000 },
  onMessage: (frame, context) => engine.ingest(sessionOf(context), frame),
  onEvent: (event) => logger.info(event),
});

guard.attach(socketLike);
```

See **[WebSocket Guard](WebSocket-Guard)** for upgrade handling, adapters and
backpressure.

## Add client telemetry

```ts
import { TelemetryClient, VisibilitySignal, connect, createHmacSigner } from "@martinsuii/strictly-client";

const connection = connect({
  url: `wss://game.example.com/ws?token=${token}`,
  signer: createHmacSigner(publicKey, "k1"),
  onFrame: (frame) => apply(frame),
});

const telemetry = new TelemetryClient({
  signer: createHmacSigner(publicKey, "k1"),
  send: (frame) => connection.send("telemetry", { trust: "untrusted", events: frame.events }),
});
telemetry.start();

new VisibilitySignal({ emit: (draft) => telemetry.ingest(draft) }).start();
```

On the server:

```ts
for (const record of frame.events) {
  engine.recordSignal(sessionId, { code: record.code, severity: record.severity });
}
```

These signals are clamped below `kick` by design.

## Run the demo

```bash
git clone https://github.com/martinsuii/strictly
cd strictly
npm install
npm run example     # build browser bundle + serve http://localhost:8080
npm run cheat       # scripted replay / speedhack / oversized-frame scenarios
```

## Next

- **[Architecture](Architecture)**
- **[Core Engine](Core-Engine)**
- **[Threat Model](Threat-Model)**
