# Client Telemetry (`@martinsuii/strictly-client`)

Browser-side friction and hints. **Everything here is untrusted**: it is stamped
`trust: "untrusted"` and clamped below the server's `kick` threshold.

## What each signal proves

| Signal | Proves | Needs server corroboration from |
| --- | --- | --- |
| `visibility.hidden`, `focus.lost` | Tab reported hidden/unfocused | Movement while hidden; physics/rate violations |
| `input.untrusted_event` | Event lacked `isTrusted` | Impossible input rates; physics violations |
| `input.uniform_cadence` | Key intervals were low-variance | Server-observed action cadence |
| `input.impossible_chord` | N keys were down at once | Action legality/cooldowns |
| `input.straight_pointer` | Pointer path was near-perfectly straight | Aim/position physics |
| `frame.stall`, `frame.clock_regression` | Frames stalled / time regressed | Clock-ratio checks; sequence gaps |
| `tamper.*` | A global looked non-native; devtools seemed open | Nothing on its own |
| `friction.state` | Local friction was applied | Verdict/score history |

## Signals

All implement `{ start(), stop(), running }` and accept
`{ window?, document?, now?, emit? }` — no global access at import time, so SSR is
safe and tests need no JSDOM.

```ts
import { InputSignal, FrameSignal, TamperSignal, VisibilitySignal } from "@martinsuii/strictly-client";

const visibility = new VisibilitySignal({ emit: (d) => telemetry.ingest(d) });
const input = new InputSignal({ windowSize: 32, minSamples: 12, uniformCvThreshold: 0.05 });
const frames = new FrameSignal({ stallThresholdMs: 250 });
const tamper = new TamperSignal({ checkDevtools: true, functionNames: ["fetch", "WebSocket"] });
```

### InputSignal

- `isTrusted === false` and zero-detail clicks → `input.untrusted_event`,
  `input.synthetic_click`.
- Coefficient of variation of key intervals below `uniformCvThreshold` →
  `input.uniform_cadence`.
- More than `maxChord` simultaneous keys → `input.impossible_chord`.
- Endpoint-distance/path-length ratio above `straightnessThreshold` →
  `input.straight_pointer`.

`input.stats` exposes mean interval, CV, straightness and max chord.

### FrameSignal

Gaps above `stallThresholdMs` while visible → `frame.stall` (rate-limited by
`reportCooldownMs`). Regressing timestamps → `frame.clock_regression`.

### TamperSignal

`check()` verifies `Function.prototype.toString`, a small global allowlist, and an
optional devtools viewport heuristic. `start()` runs it immediately and then on an
interval. Bypassable by design; report, don't punish.

## Reporter

```ts
const telemetry = new TelemetryClient({
  flushIntervalMs: 1_000,
  maxQueue: 128,
  maxBatch: 16,
  signer: createHmacSigner(publicKey, "k1"),
  send: (frame) => connection.send("telemetry", { trust: "untrusted", events: frame.events }),
});
telemetry.start();
telemetry.record("demo.event", { a: 1 }, "notice");
await telemetry.flush();
```

- `seq` is monotonic per client; `ts` never regresses (monotonic guard).
- `warn`-severity records flush on a microtask while started.
- Queue is bounded; overflow does not throw and increments `stats.dropped`.
- Signing uses Web Crypto (HMAC-SHA256) over canonical JSON; signer errors send
  the batch unsigned rather than dropping it.

Frame shape:

```json
{
  "v": 1, "type": "telemetry", "seq": 7, "ts": 1730000000000,
  "nonce": "…", "trust": "untrusted", "kid": "k1", "sig": "…",
  "events": [{ "code": "input.synthetic_click", "severity": "warn", "ts": 1730000000000, "trust": "untrusted", "detail": {} }]
}
```

Server side: feed each record into `engine.recordSignal(sessionId, ...)`.

## Friction ladder

```ts
const friction = new FrictionController({
  maxAction: "challenge",
  stepDownMs: 30_000,
  minRaiseIntervalMs: 250,
  onApply: (info) => telemetry.ingest(friction.toSignal()),
});

friction.raise("server score", "throttle_input");
```

Ladder: `flag → throttle_input → challenge → block_submit`. Rules:

- raises never de-escalate and never exceed `maxAction`,
- raises inside `minRaiseIntervalMs` are ignored,
- `tick()` steps down one tier after `stepDownMs`,
- `reset()` clears immediately,
- **no ban tier** — banning is a server decision.

## Transport

```ts
const connection = connect({
  url: `wss://game.example.com/ws?token=${token}`,
  signer: createHmacSigner(publicKey, "k1"),
  heartbeatIntervalMs: 15_000,
  reconnect: { enabled: true, baseDelayMs: 250, maxDelayMs: 15_000, maxAttempts: 0 },
  onOpen: () => {},
  onFrame: (frame) => {},
  onClose: (info) => {},
  onError: (error) => {},
});
```

`send(type, payload)` builds `{ v, type, seq, ts, nonce, ...payload }` (envelope
fields win over payload keys), signs with canonical JSON when a signer is set, and
preserves frame order through an async signing chain. `state` is
`connecting | open | closed`.

Next: **[Threat Model](Threat-Model)**.
