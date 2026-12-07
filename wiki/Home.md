# Welcome to the strictly wiki

`strictly` is a modular anti-cheat toolkit for Node.js multiplayer games, split
into three packages you can adopt independently:

| Package | Role |
| --- | --- |
| `@martinsuii/strictly` | Authoritative server engine |
| `@martinsuii/strictly-ws` | WebSocket transport guard |
| `@martinsuii/strictly-client` | Browser telemetry & friction |

## Start here

- **[Getting Started](Getting-Started)** — install, first session, first verdict
- **[Architecture](Architecture)** — how the three packages compose
- **[Core Engine](Core-Engine)** — guards, suspicion scoring, events
- **[WebSocket Guard](WebSocket-Guard)** — upgrade, frames, auth, replay
- **[Client Telemetry](Client-Telemetry)** — signals, reporting, friction
- **[Overwatch](Overwatch)** — behavioural baselines and sudden skill-jump signals
- **[Threat Model](Threat-Model)** — what each detection proves (and doesn't)
- **[Operations](Operations)** — metrics, tuning, escalation policy
- **[FAQ](FAQ)** — common questions and gotchas

## The one rule that matters

> Client-side checks are **telemetry, not a security boundary**. They are tagged
> `source: "client"`, weighted low, and clamped below the `kick` threshold. Only
> server-observed evidence can punish a player.

## Quick taste

```ts
import { StrictlyEngine } from "@martinsuii/strictly";

const engine = new StrictlyEngine({ physics: { positionOf: (s) => s } });
const session = engine.createSession();

const result = engine.ingest(session, {
  type: "move",
  seq: 1,
  clientTs: Date.now(),
  nonce: crypto.randomUUID(),
  state: { x: 0.1, y: 0, z: 0 },
});

console.log(result.accepted, result.verdict, result.score, result.reason);
```

Continue with **[Getting Started](Getting-Started)**.
