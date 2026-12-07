# Overwatch (`@martinsuii/strictly-overwatch`)

Behavioural anomaly detection. Feed it finished match results; it learns a
player's baseline and signals your game when recent play is statistically
implausible for that player.

> **Advisory only.** Overwatch never bans, never closes sockets, and never
> mutates authoritative state. It fires one signal and waits for you.

## Integration

```ts
import { StrictlyEngine } from "@martinsuii/strictly";
import { OverwatchMonitor } from "@martinsuii/strictly-overwatch";

const engine = new StrictlyEngine<PlayerState>({ physics: { positionOf: (s) => s } });

const overwatch = new OverwatchMonitor({
  engine,                                       // attach to core
  sessionFor: (playerId) => sessions.get(playerId) ?? null,
});

overwatch.on((event) => {
  if (event.type === "overwatch.signal") {
    moderation.escalate(event.playerId, event);
  }
});

overwatch.recordMatch(playerId, { outcome: "win", performance: 91 });
```

`attachOverwatch(engine, options)` is the same as a function call, and
`monitor.attach(engine, { sessionFor })` returns a detach function.

## Detectors

| Signal | Condition | Weight |
| --- | --- | --- |
| `overwatch.skill_jump` | recent mean ≥ 3.5 robust σ above baseline median **and** ≥ 35 % higher | 3–6 |
| `overwatch.win_streak` | all recent wins, baseline win rate ≤ 75 % | 3 |
| `overwatch.unbeaten` | ≥ 12 retained matches, zero losses | 2 |
| `overwatch.peak_metric` | configured metric jumps past `min` from a low baseline | 2 |
| `overwatch.too_consistent` | elevated performance, CV < 0.06, not a rising ramp | 2 |

Baselines use median + MAD, so one absurd match cannot move them. Nothing runs
until `minBaselineSamples` (8) older matches exist.

## Risk and hand-off

```
the same detector replaces its contribution (no compounding)
contributions decay 20 % per match
risk = Σ contributions
watch 1.5 · review 4.5 · flag 9    (signalAt defaults to review)
```

At or above `signalAt` the monitor emits `overwatch.signal` **once**, latches, and
stops detecting until `acknowledge()` / `reset()` (or `latchMs` expiry). Signals
are also forwarded to `engine.recordSignal()`, so the core suspicion score sees
them — clamped below `kick`.

## Why it is quiet

- `watch` does not signal.
- Gradual improvement does not signal: rising ramps are excluded from
  `too_consistent`, and the baseline keeps moving with the player.
- Always-strong players have a high baseline, so a jump yields z ≈ 0.
- New accounts are ignored until a baseline exists.

## Honest limits

Correlation, not evidence. It cannot separate a cheater from a smurf, a returning
player, a rank/mode change, or luck on a small sample. Use it to decide who to
**look at**, never as the sole basis for a ban.
