# Architecture

## Four packages, one trust boundary

```
┌────────────────────┐
│  game client (JS)  │  untrusted: can be patched, replayed, re-implemented
│ strictly-client    │  emits hints, not facts
└─────────┬──────────┘
          │ frames (bytes)
          ▼
┌────────────────────┐
│  strictly-ws       │  cheap, fail-closed checks BEFORE application code:
│  UpgradeGate       │    origin, auth hook, header caps, connect rate, caps
│  FrameGuard        │    byte cap → UTF-8 → depth/keys → JSON → schema
│  EnvelopeAuth      │    HMAC-SHA256, key rotation, freshness, constant time
│  Sequence/Nonce    │    replay window + TTL nonce cache
│  Heartbeat         │    liveness + RTT for clock correction
│  Backpressure      │    bounded outbound queue, priority drops
└─────────┬──────────┘
          │ parsed, authenticated envelopes
          ▼
┌────────────────────┐
│  strictly (core)   │  authoritative: sees only server-observable facts
│  Clock/Sequence    │    elapsed-time ratios, sequence watermarks
│  Rate/Physics      │    token buckets, movement plausibility
│  State rules       │    host rules over proposed state
│  Suspicion         │    decaying score → allow/warn/throttle/review/kick
│  EventBus          │    structured events, bounded ring, isolated sinks
└─────────▲──────────┘
          │ recordSignal() — untrusted telemetry, clamped below kick
┌─────────┴──────────┐
│ strictly-overwatch │  behavioural: match results → median/MAD baseline
│  skill_jump        │    sudden implausible improvement
│  win_streak        │    perfect streak against a losing baseline
│  unbeaten          │    no losses in retained history
│  peak_metric       │    accuracy/K-D outliers
│  too_consistent    │    machine-like repetition
└────────────────────┘

┌────────────────────┐
│  strictly-mirage   │  decoys: invisible canaries, real hitboxes
│  decorate()        │    hidden: true entities merged into broadcast state
│  onShot()          │    ray → hit / near-miss on a canary
│  onAim()/onMove()  │    sustained aim, invisible-obstacle skirting
└─────────┬──────────┘
          │ reportServerEvidence() — trusted, source: "server"
          ▼
     (core engine)
```

Key consequence: **nothing in `strictly-client` is trusted**, nothing in
`strictly-ws` needs game knowledge, **overwatch is advisory**, and **mirage
provides hints**. The core engine is the only place that decides verdicts.

## Why the split?

- **Bloat control.** A headless game server imports core only; a custom
  transport (uWebSockets.js, Bun, QUIC) implements `WsLike` and skips the `ws`
  binding; a browser bundle imports client only.
- **Failure isolation.** Schema/byte/auth failures never reach game code; a
  throwing rule or event sink never breaks the socket loop.
- **Behavioural is optional and decoupled.** Overwatch consumes match results the
  host already trusts and talks to the engine through one method
  (`recordSignal`), so it can be added or removed without touching the hot path.
- **Decoys are optional and gated.** Mirage only deploys for sessions above a
  suspicion floor, and its evidence enters through `reportServerEvidence`.
- **Testability.** Every guard is a plain class with an injected clock. The
  suite runs without JSDOM, without a network, and without timers where possible.

## Data flow of one frame

1. Transport delivers bytes.
2. `FrameGuard`: length cap (no parse), UTF-8, structural scan, `JSON.parse`,
   compiled schema → typed envelope.
3. `EnvelopeAuthenticator`: version, freshness, `kid`, constant-time HMAC.
4. Replay: `SequenceGuard` per stream + `NonceCache`.
5. `WsGuard.onMessage` hands the envelope to the host.
6. Host calls `engine.ingest(sessionId, envelope)`.
7. Engine runs rate → sequence → nonce → clock → physics → state rules
   (short-circuiting on rate).
8. `SuspicionScorer` accumulates weights, applies hysteresis, maps to a verdict.
9. Events are pushed to the bounded `EventBus`; `ValidationResult` is returned.
10. Host applies state if `accepted`, closes if `kick`.

## State ownership

| State | Owned by | Lifetime |
| --- | --- | --- |
| Upgrade slots, per-IP rates | `UpgradeGate` | connection open → `release()` |
| Frame/schema/auth/replay per socket | `WsGuard` | `attach()` → close |
| Authoritative session state, score, evidence | `StrictlyEngine` | `createSession()` → close/sweep |
| Signal statistics, friction | `strictly-client` | page lifetime |

All maps are keyed for O(1) access and cleaned on close: `release()`,
`WsGuard` close handling, `engine.closeSession()`, LRU/idle sweeps.

## Failure policy

| Failure | Behaviour |
| --- | --- |
| Oversized frame | Reject pre-parse, close 1009 |
| Malformed JSON / bad UTF-8 | Reject, close 1008 (configurable) |
| Schema violation | Reject, report; socket stays open |
| Bad signature / stale timestamp | Reject, close 1008 |
| Sequence/nonce replay | Reject, close 1008, `replay` event |
| Rate bucket empty | Reject, `throttledUntil`, no state applied |
| Physics/state violation | Reject state, add suspicion |
| Throwing rule | Converted to `rule.error` failure |
| Throwing event sink | Contained, `listener_error` diagnostic |
| Outbound overflow | Drop cosmetic first, close after sustained hard limit |

## Next

- **[Core Engine](Core-Engine)**
- **[WebSocket Guard](WebSocket-Guard)**
- **[Threat Model](Threat-Model)**
