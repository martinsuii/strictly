# @martinsuii/strictly

[![npm](https://img.shields.io/npm/v/@martinsuii/strictly?color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly?color=green)](../../LICENSE)

Authoritative server-side anti-cheat engine for Node.js: clock skew/speed-hack
detection, sequence/nonce replay protection, token-bucket rate limiting,
physics plausibility, declarative state rules, and decaying suspicion scoring
that emits one structured event per detection.

- **Zero runtime dependencies.**
- **O(1) per-message state**, bounded memory, no `await`/timers/I-O on the hot path.
- **Composable**: use `StrictlyEngine`, or import a single guard from a subpath.

## Install

```bash
npm install @martinsuii/strictly
```

Package page: <https://www.npmjs.com/package/@martinsuii/strictly>

## Quick start

```ts
import { StrictlyEngine } from "@martinsuii/strictly";

interface PlayerState {
  x: number;
  y: number;
  z: number;
}

const engine = new StrictlyEngine<PlayerState>({
  physics: { positionOf: (state) => state },
  config: { physics: { maxSpeed: 12 } },
});

engine.on((event) => console.log(event.type, event.code, event.detail));

const sessionId = engine.createSession({ principalId: "player-1" as never });

const result = engine.ingest(sessionId, {
  type: "move",
  seq: 1,
  clientTs: Date.now(),
  nonce: crypto.randomUUID(),
  state: { x: 0.1, y: 0, z: 0 },
});

if (!result.accepted) {
  console.log("rejected:", result.reason, result.verdict, result.score);
}

console.log(engine.snapshot(sessionId));
```

## What it validates

| Guard | Signal | Default weight |
| --- | --- | --- |
| `ClockGuard` | RTT-corrected offset, elapsed-time ratio, frozen clocks | 3–12 |
| `SequenceGuard` | Duplicate/backwards/out-of-window sequences (64-bit window) | 4–10 |
| `NonceCache` | Nonce reuse inside a TTL | 10 |
| `RateGuard` | Per-action token buckets + byte budget | 6 |
| `PhysicsGuard` | Speed, acceleration, teleport, prediction error, tick delta | 8 |
| `StateGuard` | Bounds, max delta, monotonic fields, forbidden transitions, cooldowns | 6 |

Suspicion decays with a configurable half-life and maps to
`allow → warn → throttle → review → kick` with hysteresis.

## Untrusted telemetry

`engine.recordSignal()` accepts hints forwarded from `@martinsuii/strictly-client`.
They are labelled `source: "client"` and clamped below the kick threshold, so
client-side checks can corroborate but never punish.

## Subpath exports

`/clock`, `/sequence`, `/rate`, `/physics`, `/state`, `/suspicion`, `/sessions`,
`/events`, `/engine`, `/types`.

## Docs

- [Threat model](../../docs/threat-model.md)
- [API reference](../../docs/api.md)
- [Performance](../../docs/performance.md)

MIT
