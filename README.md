# strictly

[![npm core](https://img.shields.io/npm/v/@martinsuii/strictly?label=%40martinsuii%2Fstrictly&color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly)
[![npm ws](https://img.shields.io/npm/v/@martinsuii/strictly-ws?label=%40martinsuii%2Fstrictly-ws&color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-ws)
[![npm client](https://img.shields.io/npm/v/@martinsuii/strictly-client?label=%40martinsuii%2Fstrictly-client&color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-client)
[![npm overwatch](https://img.shields.io/npm/v/@martinsuii/strictly-overwatch?label=%40martinsuii%2Fstrictly-overwatch&color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-overwatch)
[![npm mirage](https://img.shields.io/npm/v/@martinsuii/strictly-mirage?label=%40martinsuii%2Fstrictly-mirage&color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-mirage)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly?color=green)](LICENSE)
[![tests](https://img.shields.io/badge/tests-281%20passing-brightgreen)](packages/strictly/test)

Modular anti-cheat for Node.js multiplayer games: **client telemetry**, a
**WebSocket transport guard**, an **authoritative server engine**, plus optional
**behavioural** and **decoy** modules.

```
npm install @martinsuii/strictly @martinsuii/strictly-ws @martinsuii/strictly-client
```

| Package | What it does | npm | Runtime deps |
| --- | --- | --- | --- |
| **@martinsuii/strictly** ([source](packages/strictly)) | Clock/speed-hack, replay/nonce, rate, physics and state validation; decaying suspicion; structured events | [npm](https://www.npmjs.com/package/@martinsuii/strictly) | none |
| **@martinsuii/strictly-ws** ([source](packages/strictly-ws)) | Upgrade gate, frame caps, strict schemas, HMAC envelopes, replay windows, heartbeats, backpressure | [npm](https://www.npmjs.com/package/@martinsuii/strictly-ws) | none (`ws` optional peer) |
| **@martinsuii/strictly-client** ([source](packages/strictly-client)) | Visibility/input/frame/tamper signals, batched telemetry, friction ladder, transport | [npm](https://www.npmjs.com/package/@martinsuii/strictly-client) | none |
| **@martinsuii/strictly-overwatch** ([source](packages/strictly-overwatch)) | Behavioural baseline + sudden skill-jump detection; signals your game through the core engine | [npm](https://www.npmjs.com/package/@martinsuii/strictly-overwatch) | none (peer: strictly) |
| **@martinsuii/strictly-mirage** ([source](packages/strictly-mirage)) | Invisible canary entities with real hitboxes; exposes ESP/aimbot tooling as server-observed evidence | [npm](https://www.npmjs.com/package/@martinsuii/strictly-mirage) | none (peer: strictly) |

> **Trust model in one line:** client checks are *untrusted telemetry*, tagged
> `source: "client"` and capped below the `kick` verdict. Only server-observed
> evidence can punish.

## Install

```bash
npm install @martinsuii/strictly        # authoritative server engine
npm install @martinsuii/strictly-ws     # WebSocket transport guard
npm install @martinsuii/strictly-client # browser telemetry & friction
npm install @martinsuii/strictly-overwatch # behavioural anomaly signals
npm install @martinsuii/strictly-mirage     # invisible canary decoys
```

For development:

```bash
npm install        # Node >= 22.6 for the dev/test loop
npm run verify     # typecheck + dual build + 281 tests + attacker scenarios
npm run example    # browser demo on http://localhost:8080
npm run bench      # ingest / frame-parse / HMAC throughput
```

Published packages support Node **>= 20.11**. Tests run TypeScript directly via
Node's type stripping; no test framework or bundler is required.

## The 30-second version

```ts
import { StrictlyEngine } from "@martinsuii/strictly";

const engine = new StrictlyEngine({
  physics: { positionOf: (s) => s },
});

const session = engine.createSession();
engine.on((e) => console.log(e.type, e.code, e.source, e.detail));

const result = engine.ingest(session, {
  type: "move",
  seq: 1,
  clientTs: Date.now(),
  nonce: crypto.randomUUID(),
  state: { x: 0.1, y: 0, z: 0 },
});

if (!result.accepted) socket.close(1008, result.reason ?? "rejected");
```

Wire it behind the WS guard for schema/auth/replay, and send the client package's
telemetry into `engine.recordSignal()` for corroboration — never for punishment.

## Repository layout

```
packages/strictly          core engine (types, 8 guards, engine, tests)
packages/strictly-ws       transport guard + ws binding + tests
packages/strictly-client   browser signals, reporter, friction, transport
packages/strictly-overwatch behavioural baselines + skill-jump signals
packages/strictly-mirage     invisible canary decoys + hit detection
examples/echo-game         runnable HTTP + WS + browser demo
examples/headless-cheat.ts scripted attacker / smoke test
bench/                     micro-benchmarks
docs/                      threat model, API, performance
wiki/                      GitHub wiki source pages
```

## Documentation

- [Threat model](docs/threat-model.md) — what each check can and cannot prove
- [API reference](docs/api.md)
- [Performance](docs/performance.md)
- [Wiki](wiki/Home.md) — guides, recipes, operations
- Per-package READMEs: [core](packages/strictly/README.md),
  [ws](packages/strictly-ws/README.md),
  [client](packages/strictly-client/README.md)

## Does it build cleanly?

```bash
npm run typecheck   # strict TS, exactOptionalPropertyTypes, noUncheckedIndexedAccess
npm run build       # dist/esm + dist/cjs for all five packages
npm test            # 281 tests: unit, integration, ESM/CJS interop
npm run cheat       # replay → 1008, clock speedup → escalation, oversized → 1009
```

## Design guarantees

- **Zero runtime dependencies.** Only `node:crypto` in core (one `randomUUID`).
- **No blocking work.** Lazy token refills, lazy score decay, budgeted sweeps,
  `unref()`'d timers, no `await` on the validation path.
- **O(1) per-message state.** Session map, bigint sequence windows, TTL nonce
  cache, incremental clock statistics.
- **Fail-closed, never throw.** Rule errors → `rule.error`; sink errors →
  `listener_error`; invalid config → clamped.
- **Explainable.** `engine.snapshot(id)` returns score, verdict and a bounded
  evidence trail.

## License

MIT
