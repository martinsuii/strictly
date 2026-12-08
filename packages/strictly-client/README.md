# @martinsuii/strictly-client

[![npm](https://img.shields.io/npm/v/@martinsuii/strictly-client?color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-client)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly-client?color=green)](../../LICENSE)

Browser telemetry and friction for `@martinsuii/strictly`. Zero runtime
dependencies, SSR-safe (no `window` access at import time), and built on a
structural DOM subset so it can be tested without JSDOM.

> **Client checks are untrusted telemetry, not a security boundary.**
> Everything this package emits is stamped `trust: "untrusted"` and is clamped
> below the server's `kick` threshold.

## What each signal can and cannot prove

| Signal | Can prove | Needs server corroboration from |
| --- | --- | --- |
| `visibility.hidden`, `focus.lost` | The tab reported hidden/unfocused | Movement while hidden, physics/rate violations |
| `input.untrusted_event` | An event lacked `isTrusted` | Impossible input rates, physics violations |
| `input.uniform_cadence` | Key intervals were low-variance | Server-observed action cadence |
| `input.impossible_chord` | N keys were simultaneously down | Action legality/cooldowns |
| `input.straight_pointer` | Pointer path was near-perfectly straight | Aim/position physics |
| `frame.stall`, `frame.clock_regression` | Frames stalled or time regressed | Clock-ratio checks, sequence gaps |
| `tamper.*` | A global looked non-native / devtools open | Nothing on its own |
| `friction.state` | Local friction was applied | Verdict/score history |

## Install

```bash
npm install @martinsuii/strictly-client
```

Package page: <https://www.npmjs.com/package/@martinsuii/strictly-client>

## Quick start

```ts
import {
  InputSignal,
  TelemetryClient,
  VisibilitySignal,
  connect,
  createHmacSigner,
} from "@martinsuii/strictly-client";

const connection = connect({
  url: `wss://game.example.com/ws?token=${token}`,
  signer: createHmacSigner(publicKey, "k1"),
  heartbeatIntervalMs: 15_000,
  reconnect: { enabled: true },
  onFrame: (frame) => applyServerState(frame),
});

const telemetry = new TelemetryClient({
  flushIntervalMs: 1_000,
  signer: createHmacSigner(publicKey, "k1"),
  send: (frame) => connection.send("telemetry", { trust: "untrusted", events: frame.events }),
});
telemetry.start();

const visibility = new VisibilitySignal({ emit: (draft) => telemetry.ingest(draft) });
visibility.start();

const input = new InputSignal({ emit: (draft) => telemetry.ingest(draft) });
input.start();

connection.send("move", { x: 1, y: 2 });
```

## Friction

```ts
import { FrictionController } from "@martinsuii/strictly-client";

const friction = new FrictionController({
  maxAction: "challenge",      // hard cap
  stepDownMs: 30_000,          // de-escalate one tier after quiet time
  onApply: (info) => telemetry.ingest(friction.toSignal()),
});

friction.raise("server score", "throttle_input");
```

Ladder: `flag → throttle_input → challenge → block_submit`. There is no ban
tier: banning is a server decision.

## Notes

- Signing with `createHmacSigner` uses Web Crypto (browser + Node 20+) and is
  best-effort: the key is in the bundle. It is deterrence and attribution.
- `connect()` frames are canonicalised with the same algorithm as the server, so
  HMAC verification succeeds regardless of key order.
- All timers are `unref()`'d where supported, and every signal is a no-op when
  the relevant DOM API is absent.
- Mirage decoys arrive with `hidden: true`. Run every entity list through
  `filterHiddenEntities()` before rendering, collision, aim assist or audio.

## Docs

- [Threat model](../../docs/threat-model.md)
- [API reference](../../docs/api.md)

MIT
