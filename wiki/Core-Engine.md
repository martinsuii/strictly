# Core Engine (`@martinsuii/strictly`)

`StrictlyEngine<TState>` composes six guards, a decaying suspicion scorer, a
bounded session store and an event bus. It performs **no I/O** and never awaits.

## Construction

```ts
const engine = new StrictlyEngine<Player>({
  config: { physics: { maxSpeed: 12 }, clock: { minSpeedSamples: 4 } },
  now: () => performance.now(),          // monotonic; inject a fake in tests
  sink: (event) => logger.info(event),
  rules: [boundsRule("x", (s) => s.x, -512, 512)],
  physics: { positionOf: (s) => s },
  autoSweep: true,
});
```

Config is deep-merged over `defaultConfig`, clamped, and frozen. Unknown numbers
(NaN/Infinity) are replaced with safe values; structural errors throw at boot.

## Envelope

| Field | Purpose |
| --- | --- |
| `type` | Rate-limit bucket + telemetry label (`move`, `chat`, `action`, ...) |
| `stream` | Independent sequence stream (default `"default"`) |
| `seq` | Monotonic per-stream number |
| `nonce` | Single-use value (replay protection) |
| `clientTs` | Client timestamp, same epoch as previous samples |
| `dtMs` | Client tick delta; **prefer server tick deltas when available** |
| `bytes` | Original wire size, charged to the byte bucket |
| `state` | Proposed authoritative state |
| `predicted` | Server prediction to diff against `state` |
| `payload` | Opaque application data |

## Result

```ts
interface ValidationResult<TState> {
  accepted: boolean;
  verdict: "allow" | "warn" | "throttle" | "review" | "kick";
  score: number;
  sessionId: SessionId;
  violations: StrictlyEvent[];
  state: TState | null;
  throttledUntil?: Milliseconds;
  reason: RejectReason | null;
  at: Milliseconds;
}
```

`accepted` is the only field you must branch on. `reason` explains rejections;
`violations` carries this frame's events (already emitted to subscribers).

## Guards

### ClockGuard — speed hacks and clock tampering

Compares **elapsed client time** with **elapsed server time**; the server clock is
authoritative.

- RTT-corrected offset (`clientTs − (serverNow − rtt/2)`), EWMA-smoothed.
- Ratio band: `|ratio − 1| ≤ max(speedTolerance, k × σ)`, where σ is the running
  standard deviation of observed ratios.
- Absolute floor (`jitterSigmaFloorMs`) absorbs sub-frame noise.
- Alerts only after `minSpeedSamples` consecutive out-of-band samples.
- Emits `clock_skew`, `clock_speed_anomaly`, `clock_freeze`, `clock_backwards`.

### SequenceGuard — ordering and replay

Per-stream watermark and a 64-bit window (`bigint`). Out-of-order delivery inside
the window is accepted once; duplicates and stale messages are rejected.
`strictMonotonic` disables the window entirely.

### NonceCache — single use

Bounded map with TTL and insertion-order eviction. Events carry an FNV
fingerprint, never the raw nonce.

### RateGuard — token buckets

Lazy refill from integer-millisecond deltas. Per-action buckets plus an optional
byte bucket. A refusal is all-or-nothing and returns `retryAfterMs`, surfaced as
`ValidationResult.throttledUntil`.

### PhysicsGuard — movement plausibility

dt bounds, max speed, max acceleration, teleport distance, and prediction error
against a server-side `predicted` position. Tolerances are multipliers, so you can
match your simulation's grace.

### StateGuard — host rules

```ts
new StateGuard<Player>([
  boundsRule("bounds.x", (s) => s.x, -512, 512),
  maxDeltaRule("health", (s) => s.health, 10),
  monotonicFieldRule("matchTime", (s) => s.matchTime),
  forbiddenTransitionRule("phase", (s) => s.phase, [["dead", "playing"]]),
  cooldownRule("dash", (s) => s.lastDashAt, 1_500),
]);
```

Rules are pure; a throwing rule becomes a `rule.error` failure. `first-failure`
(default) or `all` mode.

## Suspicion and verdicts

```
score decays:  score × 0.5^(Δt / halfLife)
verdict tiers: warn 5 · throttle 20 · review 50 · kick 85
hysteresis:    de-escalate only below threshold − 3
```

- Weights are per violation code (`config.suspicion.weights`) with a fallback.
- Evidence is kept in a bounded ring (`evidenceLimit`, default 32) and returned by
  `engine.snapshot(id)`.
- `suspicion_raised` fires once when a session first leaves `allow`;
  `verdict_escalated` fires on every stricter tier.

## Untrusted client signals

```ts
engine.recordSignal(sessionId, { code: "input.synthetic_click", weight: 3 });
```

Signals emit `input_jitter` events with `source: "client"` and their contribution
is clamped so the score can never reach the `kick` threshold from client
evidence alone.

## Lifecycle and cleanup

```ts
engine.hasSession(id);      // O(1)
engine.closeSession(id);    // frees guards, nonces, score, evidence
engine.sweep();             // budgeted idle eviction (resumable)
engine.dispose();            // idempotent; clears timers and sinks
```

Capacity eviction is LRU; idle eviction is TTL-based with `sweepBudget` per call.
Both emit `session_evicted`.

## Events

`StrictlyEvent` is a discriminated union on `type`, with typed `detail` per
member, plus `source`, `severity`, `weight`, `suspicionAfter`, `code`, `message`,
`id`, `at`, `sessionId`.

```ts
engine.on((event) => {
  if (event.type === "clock_speed_anomaly") {
    histogram.observe(event.detail.ratio);
  }
});
```

A throwing sink is isolated and reported as `listener_error`.

## Subpath imports

Use one guard without the engine:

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

Next: **[WebSocket Guard](WebSocket-Guard)**.
