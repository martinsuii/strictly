# Threat Model

`strictly` defends against **cheating players**. It does not defend against a
compromised server, a malicious host operator, or an attacker who controls the
client binary and never violates server-side rules.

## Trust boundaries

- **`source: "server"`** — derived only from server observations: sequence
  numbers, nonces, arrival timing, rate budgets, wire sizes, previously accepted
  state. Safe to act on; may reach `kick`.
- **`source: "client"`** — anything the client reports. Attacker-controlled.
  Clamped below `kick`; corroboration only.

## STRIDE-lite

| Threat | Example | Control | Residual risk |
| --- | --- | --- | --- |
| Spoofing | Cross-origin socket, stolen token | Origin allow/deny, `authorize` hook, connect rate, connection caps | Stolen credentials; token binding is a host decision |
| Tampering | Editing a signed frame | HMAC-SHA256 over canonical JSON, constant-time compare, `kid` rotation | Secret ships to the client; bypassable, raises cost only |
| Repudiation | "I never sent that" | Monotonic sequences, nonce cache, event ids | Client can stop reporting |
| Information disclosure | Raw nonces in logs | FNV fingerprints only | Host log pipeline out of scope |
| Denial of service | Frame floods, 100 MB frames, nonce floods | Pre-parse byte cap, depth/key caps, bounded queues, token buckets, bounded nonce cache | L3/L4 bandwidth is out of scope |
| Elevation of privilege | Speed hack, teleport, replay | Server-side clock ratio, physics plausibility, replay window, state rules | A cheat that moves legally is invisible |
| Automation | Scripted input | Client cadence hints + server rate/sequence/physics correlation | Hints are forgeable |
| Statistical outlier | Ten bad matches, then five elite ones | `strictly-overwatch` median/MAD baseline, robust z-score, streak and consistency detectors | Cannot separate a cheater from a smurf, rank change or genuine improvement |
| Entity enumeration / aimbot | ESP or aim snap at an invisible canary | `strictly-mirage` hidden decoys with real hitboxes; server-observed hit/aim/avoid evidence | Blind fire can hit a canary; third-party HUDs may read `hidden` entities |
| Desync abuse | Teleport via lag | Prediction error + snap distance + dt bounds | Legitimate lag triggers the same signals |

## Detection notes and false positives

- **Clock speed anomaly** — requires sustained out-of-band samples and an absolute
  deviation above `jitterSigmaFloorMs`. One GC pause cannot trip it; a client with
  an exactly-correct clock is invisible to it.
- **Clock freeze** — batching multiple frames under one timestamp looks like a
  freeze. Treat as `notice` unless other guards agree.
- **Teleport vs speed** — beyond `maxSnapDistance` → teleport (often desync or a
  legitimate respawn); smaller overshoot → speed violation.
- **Prediction error** — the most benign physics finding; expect it during lag
  compensation. Lowest weight.
- **Impossible chords** — accessibility tools and remapping software can trigger
  it. Low weight, never decisive.
- **Devtools hint** — pure heuristic, `info` severity.
- **Rate limits** — a legitimate client with a bursty input buffer can exhaust a
  bucket. Size `capacity` to your real one-second burst, not your average.
- **Behavioural `skill_jump`** — the most false-positive-prone signal in the
  toolkit. It is deliberately quiet: gradual improvement is excluded, always-
  strong players have a high baseline (z ≈ 0), and new accounts are ignored until
  `minBaselineSamples` matches exist. Still treat `flag` as "look at this player",
  never as a ban. Smurfs, returns after a break, and rank/mode changes all look
  the same statistically.
- **Uniform cadence** — replay/recording tools produce it, but so do metronomes,
  rhythm games and some input pipelines. Corroborate.

## Non-goals

- Memory editing, DLL injection, kernel drivers, binary attestation.
- Proving reported telemetry came from an unmodified client.
- Replacing server-authoritative game logic with client checks.
- Detecting cheats that never violate authoritative rules.

## Escalation policy we recommend

1. `warn` — record and dashboard.
2. `throttle` — server-side rate limits, still accepting state.
3. `review` — flag for human/offline review.
4. `kick` — only when **server-sourced** violations cross the score threshold.

Client telemetry must never cause `kick`; `engine.recordSignal()` enforces this.
The same applies to behavioural evidence: overwatch's strongest verdict is
`flag`, and its evidence reaches the engine through the same clamped channel.

Mirage decoy evidence is different: it is **server-observed** and therefore
reaches the engine through `reportServerEvidence()` without the client clamp. It
can raise a session sharply on one clean hit (40 points by default — `throttle`
tier; raise `hitWeight` to 50+ if you want one hit to reach `review`), but a
canary hit is
still an inference (a legitimate player could blind-fire through it). Keep mirage
gated behind `suspicionFloor`, run it in `shadowMode` first, and make sure the
official client hides `hidden: true` entities everywhere.

## Abuse-case checklist

- [ ] Origin allowlist configured (or `requireOrigin: false` deliberately).
- [ ] `authorize` validates a short-lived token, not a static secret.
- [ ] `gate.release()` called on every socket close.
- [ ] Frame `maxBytes` matches your largest legitimate message.
- [ ] HMAC keys rotated; old `kid`s removed after the overlap window.
- [ ] Heartbeat timeout shorter than your idle-connection budget.
- [ ] Backpressure hard limit set below your per-connection memory budget.
- [ ] Alert thresholds tuned against a week of normal traffic.
