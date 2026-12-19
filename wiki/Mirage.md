# Mirage (`@martinsuii/strictly-mirage`)

Invisible **canary decoys** with real hitboxes. Deploy them for sessions that are
already suspicious; cheats that enumerate entities (ESP/wallhack) or snap at
invisible targets reveal themselves.

> **Advisory only.** Mirage never bans, never blocks movement, never absorbs
> damage. It reports server-observed evidence and the host decides.

## Integration

```ts
import { MirageMonitor } from "@martinsuii/strictly-mirage";

const mirage = new MirageMonitor({ engine });

mirage.on((event) => {
  if (event.type === "mirage.signal") moderation.escalate(event.sessionId, event.signal);
});

// once per broadcast
const canaries = mirage.decorate(sessionId, {
  playerPosition: state.position,
  occupied: others.map((p) => p.position),
});
broadcast({ ...state, entities: [...state.entities, ...canaries] });

// when a shot resolves
mirage.onShot(sessionId, { origin: eye, direction: aim });
```

Decoys carry `hidden: true`. **The official client must filter them** —
`filterHiddenEntities()` in `@martinsuii/strictly-client` does exactly that for
rendering, collision, aim assist, audio and UI.

## Detectors

| Code | Trigger | Weight |
| --- | --- | --- |
| `mirage.hit` | authoritative ray intersects a canary | 40 |
| `mirage.snap_aim` | ray grazes within `snapRadius`, or aim held in a 4° cone for 250 ms | 12 |
| `mirage.avoid` | repeated movement skirting an invisible obstacle | 6 |

Evidence goes to the core engine through `reportServerEvidence()`, so it is
trusted (`source: "server"`) and not clamped like client telemetry. One hit is
40 points — `throttle` tier immediately (50 is `review`, so two hits cross it) —
but it is still the host's call.

## Safety rules

- Spawns only at `score >= suspicionFloor` (default 6) or in `shadowMode`.
- Never within 25 units of a real entity; never inside the player.
- No collision: walking through a canary is free; movement skirting it is only
  weak evidence.
- Shots pass through to real targets; a canary cannot shield anyone.
- Bounded: 3 active, 20 s TTL, 4 s spawn interval, deterministic placement.
- Cleared on `despawnAll()`, round end, and `session_evicted`.

## Configuration

`kinds` (`entity` | `obstacle` | `pickup`), `suspicionFloor`, `shadowMode`,
`maxActive`, `ttlMs`, `spawnIntervalMs`, `minRealDistance`, `hitWeight`,
`snapAimWeight`, `avoidWeight`, `aimConeDeg`, `aimHoldMs`, `snapRadius`,
`avoidSkirts`, `forwardToEngine`.

## Rollout advice

1. **Shadow mode** on a small cohort. Dashboard `mirage.hit` rates — if the
   official client leaks `hidden` entities you will see it immediately.
2. Confirm the client filters hidden entities in rendering, collision, aim
   assist and audio (one test per path).
3. Enable the suspicion floor. Treat a hit as a reason to review, not a ban.
4. Watch for false positives from third-party HUDs and accessibility overlays
   that read entity data.

See **[Threat Model](Threat-Model)** and **[Operations](Operations)** for the
wider policy.
