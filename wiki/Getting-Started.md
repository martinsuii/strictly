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
# optional behavioural layer:
npm install @martinsuii/strictly-overwatch
# optional decoy layer:
npm install @martinsuii/strictly-mirage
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

## Add behavioural overwatch (optional)

Overwatch learns each player's baseline from finished matches and forwards a
signal into the engine when recent play is statistically implausible.

```ts
import { OverwatchMonitor } from "@martinsuii/strictly-overwatch";

const overwatch = new OverwatchMonitor({
  engine,                                        // signals go to recordSignal()
  sessionFor: (playerId) => sessions.get(playerId) ?? null,
});

overwatch.on((event) => {
  if (event.type === "overwatch.signal") {
    moderation.escalate(event.playerId, event.signals); // your call, not ours
  }
});

// after each authoritative match result:
overwatch.recordMatch(playerId, { outcome: "win", performance: 91 });
```

It fires **once** at `review` risk, then latches until `acknowledge()` /
`reset()`. See **[Overwatch](Overwatch)** for detectors and tuning.

## Add mirage decoys (optional)

For sessions already above a suspicion floor, deploy invisible canaries with real
hitboxes. Cheats that enumerate entities shoot them; the official client hides
them with `filterHiddenEntities()`.

```ts
import { MirageMonitor } from "@martinsuii/strictly-mirage";
import { filterHiddenEntities } from "@martinsuii/strictly-client";

const mirage = new MirageMonitor({ engine });

// once per broadcast
const canaries = mirage.decorate(sessionId, {
  playerPosition: player.position,
  occupied: others.map((p) => p.position),
});
broadcast({ ...state, entities: [...state.entities, ...canaries] });

// official client: never render the canaries
const visible = filterHiddenEntities(state.entities);

// when a shot resolves
mirage.onShot(sessionId, { origin: eye, direction: aim });
```

A clean hit is 40 suspicion points (`throttle` tier; two hits cross `review`) and is reported through
`engine.reportServerEvidence()` as trusted server evidence. Mirage never blocks
movement, never absorbs damage, and never bans. See **[Mirage](Mirage)**.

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
