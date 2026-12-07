# @martinsuii/strictly-overwatch

[![npm](https://img.shields.io/npm/v/@martinsuii/strictly-overwatch?color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-overwatch)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly-overwatch?color=green)](../../LICENSE)

Behavioural overwatch for `@martinsuii/strictly`. Feed it finished match results;
it learns each player's baseline and signals your game when recent play is
statistically implausible for that player — the "was terrible for ten games, now
unstoppable" case.

It **never bans**. It emits one advisory signal, stops paying attention until you
acknowledge, and lets your game decide what to do.

```bash
npm install @martinsuii/strictly-overwatch
```

Package page: <https://www.npmjs.com/package/@martinsuii/strictly-overwatch>

## Integration (one-liner with the core engine)

```ts
import { StrictlyEngine } from "@martinsuii/strictly";
import { OverwatchMonitor } from "@martinsuii/strictly-overwatch";

const engine = new StrictlyEngine<PlayerState>({
  physics: { positionOf: (state) => state },
});

const overwatch = new OverwatchMonitor({
  engine,                                          // signals are forwarded here
  sessionFor: (playerId) => sessions.get(playerId) ?? null,
});

overwatch.on((event) => {
  if (event.type === "overwatch.signal") {
    // Your call: shadow-queue, human review, temporary restriction, ban, ...
    moderation.escalate(event.playerId, {
      risk: event.risk,
      verdict: event.verdict,
      signals: event.signals,
    });
  }
});

// After each authoritative match result:
overwatch.recordMatch(playerId, {
  outcome: "win",
  performance: 91,                    // your composite, any consistent scale
  metrics: { accuracy: 0.94, kd: 4.2 },
});
```

`attachOverwatch(engine, options)` is the same thing as a function call.
`monitor.attach(engine, { sessionFor })` returns a detach function.

## What it detects

| Signal | Fires when | Default weight |
| --- | --- | --- |
| `overwatch.skill_jump` | Recent mean is ≥ 3.5 robust σ above baseline median **and** ≥ 35 % higher | 3–6 |
| `overwatch.win_streak` | Every recent match is a win and baseline win rate ≤ 75 % | 3 |
| `overwatch.unbeaten` | ≥ 12 matches retained with zero losses | 2 |
| `overwatch.peak_metric` | A configured metric (accuracy, K/D) jumps past `min` from a baseline ≤ `baselineMax` | 2 (configurable) |
| `overwatch.too_consistent` | Elevated performance with coefficient of variation < 0.06 (strictly increasing windows excluded) | 2 |

Baselines use **median + MAD** so one absurd match can't move them. Nothing runs
until there are `minBaselineSamples` (default 8) older matches to compare against.

## Risk, verdict, hand-off

```
contributions decay 20 % per match (riskDecayPerMatch 0.8)
the same detector replaces its contribution instead of stacking
risk = Σ contributions
verdicts: watch 1.5 · review 4.5 · flag 9
```

- At `review` or above, `overwatch.signal` fires **once**.
- Then the monitor **latches**: samples are still stored, but no detection runs
  until `acknowledge(playerId)` or `reset(playerId)` (or `latchMs` elapses).
- Signals are also forwarded to `engine.recordSignal()` as untrusted telemetry,
  so they contribute to the core suspicion score but are clamped below `kick`.

`overwatch.assessment` fires when the verdict changes; `overwatch.reset` and
`overwatch.acknowledged` confirm lifecycle actions.

## Configuration

```ts
new OverwatchMonitor({
  engine,
  config: {
    recentWindow: 5,
    minBaselineSamples: 8,
    metricThresholds: {
      accuracy: { min: 0.92, baselineMax: 0.55, weight: 3 },
    },
    thresholds: { watch: 1.5, review: 4.5, flag: 9 },
    signalAt: "review",
    emitOnce: true,
    latchMs: 0,              // 0 = hold until acknowledged
    forwardToEngine: true,
  },
});
```

## Honest limits

Overwatch is **correlation, not evidence**. It cannot distinguish a cheater from:

- a returning player on a new account (smurf),
- someone who improved between seasons,
- a player whose rank/mode changed,
- luck plus a small sample.

Use it to decide *who to look at*, never as the sole basis for a ban. It is quiet
by design: `watch` does not signal, gradual improvement does not signal, and a
player who was always strong has a high baseline so a jump produces z ≈ 0.

## Tests

24 tests cover normal/mediocre play, sudden jumps, gradual improvement, always-
strong players, small samples, streaks, unbeaten histories, metric outliers,
consistency, risk decay, latching/acknowledgement, resets, invalid input, throwing
sinks, and core-engine forwarding (including the "cannot kick" invariant).

MIT
