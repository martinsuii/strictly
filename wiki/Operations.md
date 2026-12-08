# Operations

Running `strictly` in production: metrics, tuning, and incident response.

## Metrics to export

From `StrictlyEngine` events (subscribe once, forward counters):

| Metric | Source | Why |
| --- | --- | --- |
| `strictly.events{type,severity,source}` | `engine.on` | Baseline + anomaly detection |
| `strictly.sessions` | `engine.sessionCount` | Capacity headroom |
| `strictly.dropped_events` | `engine.droppedEvents` | Sink is too slow / bus undersized |
| `strictly.score{verdict}` | `snapshot()` sampling | Distribution shift |
| `strictly.rejections{reason}` | `ValidationResult.reason` | False-positive watch |

From `WsGuard`: `stats.messages`, `stats.bytesIn`, `stats.rejected`,
`stats.replayHits`, `stats.lastRttMs`, `stats.backpressure.{queued,dropped,closed}`.

From `UpgradeGate`: `connectionCount`, `peerCount`, plus your own rejection
counter in the `accept()` branch.

From `TelemetryClient`: `stats.{queued,dropped,sent,frames}`.

From `OverwatchMonitor`: `overwatch.signal` counts by `verdict`/`code`,
`overwatch.assessment` verdict transitions, share of players currently latched
(`assess(playerId)?.latched`), and the risk distribution from stored assessments.

From `MirageMonitor`: `mirage.signal` counts by code (`hit`, `snap_aim`,
`avoid`), decoys deployed per minute, hits per 1 000 sessions, and
`hidden`-entity leak reports from the client (if your client can report them).

## Tuning starting points

| Knob | Default | Guidance |
| --- | --- | --- |
| `clock.speedTolerance` | 0.12 | Raise for browser-timer-heavy clients (0.15–0.2) |
| `clock.minSpeedSamples` | 4 | Raise to 6+ for mobile/high-jitter populations |
| `clock.jitterSigmaFloorMs` | 15 | Raise if you see freeze/speed noise at low tick rates |
| `sequence.replayWindowBits` | 64 | Keep 64 unless memory-constrained |
| `sequence.nonceTtlMs` | 120 s | Must exceed max frame flight time |
| `rate.buckets.move.capacity` | 40 | ≈ one second of input at your tick rate |
| `physics.maxSpeed` | 12 | Match your simulation; tolerance 1.15 |
| `physics.maxSnapDistance` | 60 | Just above legitimate respawn distance |
| `suspicion.decayHalfLifeMs` | 30 s | 20–60 s depending on match length |
| `suspicion.thresholds.kick` | 85 | Tune only after reviewing a week of events |
| `sessions.maxSessions` | 10 000 | Per-process; divide your expected CCU by workers |
| `sessions.sweepBudget` | 256 | Lower for very tight frame budgets |
| `overwatch.minBaselineSamples` | 8 | Raise for small player pools; never below 5 |
| `overwatch.recentWindow` | 5 | 3 for fast detection, 8+ to be quieter |
| `overwatch.signalAt` | "review" | Set to "flag" during a shadow rollout |
| `overwatch.metricThresholds` | `{}` | Add accuracy/K-D only after measuring real baselines |
| `overwatch.latchMs` | 0 | 0 = hold until acknowledged; set e.g. 24 h for auto-expiry |
| `mirage.suspicionFloor` | 6 | Only deploy decoys to sessions already worth watching |
| `mirage.maxActive` | 3 | More is noisier and more expensive; 1–3 is plenty |
| `mirage.hitWeight` | 40 | One hit = `review` on the default scale |
| `mirage.shadowMode` | false | true for a measurement cohort only |

## Escalation workflow

1. **Shadow mode.** Run with `kick` unreachable in practice (raise thresholds or
   ignore the verdict) for 1–2 weeks. Dashboard every event type.
2. **Alert on rate, not on single events.** E.g. `clock_speed_anomaly` above N per
   1 000 sessions; `overwatch.signal` above N per 1 000 matches.
3. **Enable `throttle`.** Server-side rate limits only; no player-visible effect.
4. **Enable `review`.** Queue sessions and overwatch signals for human/offline
   inspection.
5. **Enable `kick`** only for server-sourced evidence, with an appeal path.

Behavioural signals should *feed* this queue, never bypass it.

## Incident response

- **Mass false positives** (e.g. after a client patch): drop the relevant weight
  to 0 in config; the guard still reports, nothing escalates. Then investigate.
- **Flood/DoS:** lower `maxBytes`, tighten `connectRate`, lower
  `maxConnectionsPerIp`, and watch `droppedEvents` (a full event ring means your
  sink is behind, not that traffic is malicious).
- **Signature failures spike:** check `kid` rollout and client clock skew before
  suspecting an attack.
- **Memory growth:** check `sessionCount`, nonce cache sizes (bounded), and the
  outbound queue (`backpressure.stats.queued`). Nothing else grows per session.

## Deployment checklist

- [ ] One engine instance per process; sessions are not shared across workers.
- [ ] `now` injected (monotonic) rather than wall clock where possible.
- [ ] Event sink is non-blocking (metrics counter or bounded queue + async writer).
- [ ] `autoSweep` enabled **or** `engine.sweep()` called on a timer/tick.
- [ ] Graceful shutdown calls `engine.dispose()` and `gate.reset()`.
- [ ] Backpressure hard limit below the per-connection memory budget.
- [ ] Heartbeat interval < load-balancer idle timeout.

## Health check example

```ts
app.get("/health/strictly", (_req, res) => {
  res.json({
    sessions: engine.sessionCount,
    droppedEvents: engine.droppedEvents,
    connections: gate.connectionCount,
    peers: gate.peerCount,
  });
});
```

Next: **[FAQ](FAQ)**.
