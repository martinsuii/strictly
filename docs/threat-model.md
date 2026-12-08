# Threat model

`strictly` defends against **cheating players**, not against a compromised server
or a determined attacker with full control of the client. This document states
what each detection can and cannot establish, and how the packages are meant to
be combined.

## Trust boundaries

```
┌───────────────┐   untrusted    ┌──────────────────────┐  trusted   ┌────────────┐
│  game client  │ ─────────────▶ │  strictly-ws guard   │ ─────────▶ │  strictly  │
│ (browser/JS)  │   frames       │  schema/auth/replay  │  envelopes │  engine    │
└───────────────┘                └──────────────────────┘            └────────────┘
        │                                    │                             │
        │ strictly-client telemetry          │ guard events                │ authoritative
        └───────────── untrusted hints ──────┴─────────────────────────────┘ verdicts
```

- **Server-observed evidence** (`source: "server"`): sequence numbers, nonces,
  arrival timing, rate budgets, wire sizes, previously accepted state. Safe to
  act on; can reach `kick`.
- **Client-reported evidence** (`source: "client"`): visibility, cadence,
  tamper hints, local friction. Attacker-controlled. The core engine clamps it
  below the `kick` threshold, and it should only ever corroborate.

## STRIDE-lite

| Threat | Example | Control | Residual risk |
| --- | --- | --- | --- |
| **Spoofing** | Forged connection from another origin | `UpgradeGate` origin allow/deny + `authorize` hook | Stolen tokens; short-lived tokens + IP binding are host decisions |
| **Tampering** | Editing a signed frame | HMAC-SHA256 over canonical JSON; key rotation via `kid` | Shared secret ships to the client — bypassable, raises cost only |
| **Repudiation** | "I never sent that" | Monotonic sequence numbers, nonce cache, structured events with ids | Client can drop telemetry entirely |
| **Information disclosure** | Nonce leakage in logs | Events carry an FNV fingerprint, never the raw nonce | Host log sinks are out of scope |
| **Denial of service** | Frame floods, 100 MB frames, nonce floods | Pre-parse byte cap, depth/key caps, token buckets, bounded nonce cache, outbound watermarks | Bandwidth at L4 is out of scope |
| **Elevation of privilege** | Speed hack, teleport, replay | Authoritative `PhysicsGuard`, `ClockGuard`, `SequenceGuard`, state rules | A perfect aimbot that moves legally is not detectable here |
| **Speed hacking** | 2× client clock | Ratio of client elapsed vs server elapsed, jitter-aware tolerance, sustained-sample requirement | Clock tampering that tracks real time exactly is invisible |
| **Replay / inject** | Re-sending a valid frame | Per-stream 64-bit replay window + nonce TTL cache | Frames replayed inside the window are accepted by design |
| **Automation** | Scripted input | Client cadence hints + server-side rate/sequence/physics correlation | Hints are trivially forged; never punish on them alone |
| **Entity enumeration / aimbot** | ESP overlay, aim snap at invisible targets | `strictly-mirage` hidden canaries with real hitboxes; server-observed hit/aim/avoid evidence via `reportServerEvidence()` | Blind fire can hit a canary; the official client must filter `hidden` entities |

## Detection notes and false positives

- **Clock speed anomaly** — needs `minSpeedSamples` consecutive out-of-band
  samples and an absolute deviation above `jitterSigmaFloorMs`. Survives GC
  pauses and background tabs; fails for clients whose clock is exactly right.
- **Clock freeze** — legitimately fired by a client that batches frames with a
  single timestamp. Treat as `notice` unless corroborated.
- **Teleport vs speed** — a single step beyond `maxSnapDistance` is classified as
  a teleport (usually desync/respawn); smaller overshoots are speed violations.
- **Prediction error** — weighted lowest of the physics findings; expect it
  during legitimate lag compensation.
- **Impossible chords** — accessibility devices and remapping tools can trigger
  this. Low weight, never decisive.
- **Devtools hint** — pure heuristic; expect noise. Kept `info`.
- **Rate limiting** — a legitimate client with a bursty input buffer can trip the
  action bucket; tune `refillPerSecond` to your real frame budget.
- **Mirage canary hits** — strong but inferential. A legitimate player can
  blind-fire through a hidden hitbox, and third-party HUDs may read entities the
  official client ignores. Keep mirage behind `suspicionFloor`, run `shadowMode`
  first, and require human review for `flag`-level outcomes.
- **Hidden-entity leaks** — if the official client renders, collides with, or
  aim-assists onto a `hidden: true` entity, every legit player looks like a
  cheater. `filterHiddenEntities()` exists for this contract; test each path.

## Non-goals

- Memory editing, DLL injection, kernel drivers, and client binary attestation.
- Detecting a cheat that never violates server-authoritative rules.
- Proving that reported telemetry came from an unmodified client.
- Replacing server-side game logic with client checks.

## Recommended escalation policy

1. `warn` — record, dashboard, no player-visible effect.
2. `throttle` — apply server-side rate limits, keep accepting state.
3. `review` — flag the session for offline/human review.
4. `kick` — only when server-sourced violations cross the configured score.

Client telemetry must never set verdicts to `kick`; `recordSignal()` enforces
this by clamping its contribution below the kick threshold.
