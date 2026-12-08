# API reference

Four packages, all dual ESM/CJS with `types` conditions:

- `@martinsuii/strictly` — authoritative server engine
- `@martinsuii/strictly-ws` — WebSocket transport guard
- `@martinsuii/strictly-client` — browser telemetry and friction
- `@martinsuii/strictly-overwatch` — behavioural anomaly detection

Type-only imports are available from `@martinsuii/strictly/types`.

## `@martinsuii/strictly`

### `new StrictlyEngine<TState>(options?)`

| Option | Type | Notes |
| --- | --- | --- |
| `config` | `StrictlyConfigInput` | Deep-partial overrides of `defaultConfig`; clamped and frozen |
| `now` | `() => number` | Monotonic clock; inject a fake in tests |
| `sink` | `(event: StrictlyEvent) => void` | Initial subscriber |
| `rules` | `Rule<TState>[]` | Appended authoritative state rules |
| `physics` | `{ positionOf(state): Vec3 }` | Enables physics validation |
| `autoSweep` | `boolean` | Starts an `unref()`'d idle-session sweeper |

Methods:

| Method | Returns | Notes |
| --- | --- | --- |
| `createSession(init?)` | `SessionId` | O(1) insert; LRU-evicts at capacity |
| `ingest(id, envelope)` | `ValidationResult<TState>` | Pure; no I/O, no `await` |
| `recordSignal(id, signal, at?)` | `StrictlyEvent \| null` | Untrusted telemetry; clamped below `kick` |
| `heartbeatRtt(id, rttMs)` | `void` | Feeds clock offset correction |
| `snapshot(id)` | `SessionSnapshot<TState> \| null` | Score, verdict, evidence, clocks, streams, buckets |
| `sweep(at?)` | `SessionId[]` | Budgeted; resumes where it stopped |
| `closeSession(id)` / `hasSession(id)` | `boolean` | O(1) |
| `on(sink)` / `once(sink)` | `() => void` | Unsubscribe function |
| `recent(limit?)` / `drain()` | `StrictlyEvent[]` | Bounded ring access |
| `dispose()` | `void` | Idempotent; clears sessions, sinks, timers |

`InboundEnvelope` fields: `type` (required), `stream`, `seq`, `nonce`,
`clientTs`, `dtMs`, `bytes`, `state`, `predicted`, `payload`.

`ValidationResult` fields: `accepted`, `verdict`, `score`, `sessionId`,
`violations`, `state`, `throttledUntil?`, `reason`, `at`.

### Standalone guards

Subpath exports let you use one detector without the composition root:

```ts
import { ClockGuard } from "@martinsuii/strictly/clock";
import { SequenceGuard, NonceCache } from "@martinsuii/strictly/sequence";
import { TokenBucket, RateGuard } from "@martinsuii/strictly/rate";
import { PhysicsGuard } from "@martinsuii/strictly/physics";
import { StateGuard, boundsRule } from "@martinsuii/strictly/state";
import { SuspicionScorer } from "@martinsuii/strictly/suspicion";
import { SessionStore } from "@martinsuii/strictly/sessions";
import { EventBus } from "@martinsuii/strictly/events";
```

### Events

`StrictlyEvent` is a discriminated union on `type`. Every member carries
`id`, `type`, `severity`, `source`, `sessionId`, `at`, `code`, `message`,
`detail`, `weight`, `suspicionAfter`. Narrow with `isEventOfType(event, "…")`.

### Configuration defaults

See `defaultConfig`. Notable values: `clock.speedTolerance` 0.12,
`sequence.replayWindowBits` 64, `rate` buckets per action class (40/s moves),
`physics.maxSpeed` 12, suspicion weights and thresholds
(`warn 5`, `throttle 20`, `review 50`, `kick 85`) with a 30 s half-life.

## `@martinsuii/strictly-ws`

### `new UpgradeGate(config)`

`accept(request): Promise<UpgradeResult>` where
`UpgradeResult = { ok: true, principal, subprotocol, release() } | { ok: false, status, code, message, retryAfterMs? }`.

Checks in order: header caps → origin → subprotocol → per-IP connect rate →
`authorize` → total/per-IP connection caps. Always call `release()` on close.

### `new FrameGuard<T>({ maxBytes, maxDepth, maxKeys, schema })`

`parse(string | Uint8Array): FrameParseResult<T>` — fails with `oversized_frame`,
`malformed_frame`, `too_deep`, `too_many_keys`, or `schema_violation` (with
`path`/`expected`). Build schemas with `s.*`, `compileSchema`, and
`signedEnvelopeSchema(type, payload)`.

### `new EnvelopeAuthenticator({ keys, currentKid, maxClockSkewMs, now? })`

`verify(envelope) → { ok: true, kid } | { ok: false, code, message }` with codes
`shape | version | missing_signature | unknown_key | bad_signature | stale | future`.
`signEnvelope(envelope, secret, kid)` and `canonicalize(value)` are exported for
clients and tests.

### `new WsGuard<T>(options)`

Options: `frame`, `auth`, `heartbeat` (or `false`), `backpressure`, `sequence`,
`now`, `onMessage`, `onEvent`, `onRtt`, `onClose`.

`attach(socket: WsLike, principal?) → detach`, `send(priority, data)`,
`sendJson(priority, value)`, `close(code, reason)`, `tick()` (drive heartbeat +
backpressure from your own loop), `dispose()`, `stats`, `maxBytes`.

`WsLike` (adapter) requires `send`, `close`, optional `bufferedAmount`, `peer`,
`ping`, `terminate`, and `on("message" | "close" | "pong" | "error", handler)`.

`strictly-ws/ws` exports `toWsLike(socket, { peer })`, `attachWsGuard(...)`, and
`wsServerOptions(guard)` (`maxPayload` mirroring, per-message deflate off).

### Backpressure and heartbeats

- `OutboundQueue`: high/low watermarks, `critical | state | cosmetic`
  priorities, cosmetic-first drops, bounded queue, hard close after sustained
  overflow.
- `HeartbeatMonitor`: ping interval, pong deadline, RTT EWMA, `unref()`'d timer,
  `tick()` for deterministic tests.

## `@martinsuii/strictly-client`

### Signals

`VisibilitySignal`, `InputSignal`, `FrameSignal`, `TamperSignal` all implement
`{ start(), stop(), running }` and emit `SignalDraft`s through `emit`.
`InputSignal`/`FrameSignal` expose `stats`; `TamperSignal` additionally exposes
`check(): TamperReport`.

### `new TelemetryClient(options)`

`record(code, detail?, severity?)`, `ingest(draft)`, `flush(): Promise<number>`,
`start()`, `stop()`, `stats`. Frames are `{ v, type: "telemetry", seq, ts,
nonce, trust: "untrusted", events, sig?, kid? }`. `createHmacSigner(secret, kid)`
uses Web Crypto when available.

### `new FrictionController(config)`

Ladder `flag → throttle_input → challenge → block_submit`, capped by
`maxAction`, one-tier step-down after `stepDownMs`, `minRaiseIntervalMs`
debounce, `reset()`, `toSignal()`. There is deliberately no ban tier.

### `connect(options)`

Returns `{ send(type, payload?), close(), state, seq, reconnectAttempts }`.
Options: `url`, `protocols`, `factory`, `now`, `nonce`, `signer`,
`heartbeatIntervalMs`, `reconnect`, `onOpen`, `onFrame`, `onClose`, `onError`.
`canonicalJson` matches the server's canonicalisation exactly.

## `@martinsuii/strictly-overwatch`

Behavioural anomaly detection. Consumes trusted match results, learns a baseline,
and emits advisory signals. Requires `@martinsuii/strictly` for engine attachment
and shared types.

### `new OverwatchMonitor(options)`

| Option | Type | Notes |
| --- | --- | --- |
| `engine` | structural `StrictlyEngine` | Attach immediately; signals forwarded via `recordSignal()` |
| `sessionFor` | `(playerId) => SessionId \| null` | Maps players to engine sessions |
| `config` | `Partial<OverwatchConfig>` | Merged over `defaultOverwatchConfig`, clamped, frozen |
| `now` | `() => number` | Clock injection |
| `sink` | `(event) => void` | Initial subscriber |
| `forwardToEngine` | `boolean` | Defaults to `config.forwardToEngine` |

Methods: `recordMatch(playerId, sample)`, `assess(playerId)`,
`baseline(playerId)`, `history(playerId)`, `acknowledge(playerId)`,
`reset(playerId)`, `attach(engine, opts)`, `detach()`, `on(sink)`,
`recent(limit)`, `drain()`, `dispose()`, `playerCount`, `configView`.

Signals: `overwatch.skill_jump`, `overwatch.win_streak`, `overwatch.unbeaten`,
`overwatch.peak_metric`, `overwatch.too_consistent`. Events:
`overwatch.signal`, `overwatch.assessment`, `overwatch.reset`,
`overwatch.acknowledged`.

Verdicts: `normal | watch | review | flag` — no `kick`, no ban, ever.

## `@martinsuii/strictly-mirage`

Invisible canary decoys with real hitboxes. Requires `@martinsuii/strictly`.

### `new MirageMonitor({ engine, config, now, sink, playerFor })`

Methods: `decorate(sessionId, { playerPosition, occupied, suspicion, at })`,
`onShot(sessionId, { origin, direction, maxDistance })`,
`onAim(sessionId, { origin, direction })`,
`onMove(sessionId, { from, to })`, `decoys(sessionId)`, `despawnAll(sessionId)`,
`attach(engine)`, `detach()`, `on(sink)`, `recent()`, `drain()`, `dispose()`.

Signals: `mirage.hit` (40), `mirage.snap_aim` (12), `mirage.avoid` (6). Events:
`mirage.signal`, `mirage.spawn`, `mirage.despawn`. Decoys carry `hidden: true`;
filter them on the official client with `filterHiddenEntities()` from
`@martinsuii/strictly-client`.

### Core: `engine.reportServerEvidence(sessionId, evidence, at?)`

Mirage reports through this new engine method. Unlike `recordSignal()` (client
sourced, clamped below `kick`), server evidence is trusted: it uses normal
suspicion math and emits `server_evidence` events with `source: "server"`.
`ServerEvidence = { code, weight, severity?, detail?, message? }`.
