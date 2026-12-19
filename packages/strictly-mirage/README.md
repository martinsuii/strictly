# @martinsuii/strictly-mirage

[![npm](https://img.shields.io/npm/v/@martinsuii/strictly-mirage?color=4cc2ff)](https://www.npmjs.com/package/@martinsuii/strictly-mirage)
[![license](https://img.shields.io/npm/l/@martinsuii/strictly-mirage?color=green)](../../LICENSE)

Invisible canary entities for `@martinsuii/strictly`. When a session is already
suspicious, mirage injects decoys with **real hitboxes** that the official client
never renders. Cheats that enumerate entities or snap at invisible targets shoot
them; legit players have no idea they exist.

Signals are reported to the core engine as **server-observed evidence** — strong,
but still advisory. Mirage never bans, never blocks movement, and never absorbs
damage.

```bash
npm install @martinsuii/strictly-mirage
```

Package page: <https://www.npmjs.com/package/@martinsuii/strictly-mirage>

## Integration

```ts
import { MirageMonitor } from "@martinsuii/strictly-mirage";

const mirage = new MirageMonitor({
  engine, // StrictlyEngine<PlayerState>
  config: { suspicionFloor: 6, maxActive: 3 },
});

mirage.on((event) => {
  if (event.type === "mirage.signal") {
    // Your call: shadow-queue, manual review, temporary restriction, ...
    moderation.escalate(event.sessionId, event.signal);
  }
});

// Once per world broadcast, per session:
const canaries = mirage.decorate(sessionId, {
  playerPosition: state.position,
  occupied: otherPlayers.map((p) => p.position),
});
broadcast({ ...state, entities: [...state.entities, ...canaries] });

// When an authoritative shot resolves:
mirage.onShot(sessionId, { origin: eyePosition, direction: aimDirection });

// Optional: continuous aim samples and validated movement
mirage.onAim(sessionId, { origin: eyePosition, direction: aimDirection });
mirage.onMove(sessionId, { from: previousPosition, to: position });
```

> **Client contract:** decoys carry `hidden: true`. The official client must drop
> them from rendering, collision, aim assist, audio and UI. Use
> `filterHiddenEntities()` from `@martinsuii/strictly-client`.

## Canary kinds

| Kind | Hitbox | Detection intent |
| --- | --- | --- |
| `entity` | Capsule | ESP/aimbot target acquisition |
| `obstacle` | AABB | Map readers / pathing around invisible geometry |
| `pickup` | Small AABB | Loot ESP |

## Detectors

| Code | Trigger | Default weight |
| --- | --- | --- |
| `mirage.hit` | authoritative shot ray intersects a canary | 40 |
| `mirage.snap_aim` | ray passes within `snapRadius`, or crosshair held in a 4° cone for `aimHoldMs` | 12 |
| `mirage.avoid` | repeated movement skirting an invisible obstacle without touching it | 6 |

One clean hit is 40 points — `throttle` tier on the core suspicion scale, and a
second hit (80) crosses `review` — and `mirage.signal` is emitted immediately for
the host either way. Weights are configurable.

## Safety invariants

- Decoys are spawned **only** when `score >= suspicionFloor` (default 6) or in
  `shadowMode` for measurement.
- Never within `minRealDistance` (default 25) of a real entity; never inside the
  player.
- No collision with player movement; shots pass through to real targets, so a
  canary can never shield someone.
- Never absorb damage, never appear in killfeed/audio/scoreboard/UI.
- Bounded: `maxActive` (3), `ttlMs` (20 s), one spawn per `spawnIntervalMs` (4 s),
  deterministic placement per session seed.
- Cleared by `despawnAll()`, round end, or when the core engine evicts the session
  (mirage subscribes to `session_evicted`).

## Configuration

```ts
new MirageMonitor({
  engine,
  config: {
    suspicionFloor: 6,
    shadowMode: false,      // true = deploy for everyone, measure false positives
    maxActive: 3,
    ttlMs: 20_000,
    spawnIntervalMs: 4_000,
    minRealDistance: 25,
    kinds: ["entity", "obstacle", "pickup"],
    hitWeight: 40,
    snapAimWeight: 12,
    avoidWeight: 6,
    aimConeDeg: 4,
    aimHoldMs: 250,
    snapRadius: 0.4,
    avoidSkirts: 3,
    forwardToEngine: true,
  },
});
```

## False positives to watch

- A client that renders `hidden` entities (the one real footgun — test it).
- Aim assist, spectator overlays or accessibility tooling that reads entity data
  and ignores the flag.
- Blind fire through a canary — a single hit is one signal, not a verdict.
- Server/client desync on shot rays; always pass the authoritative ray.

Mirage is deliberately restricted to already-suspicious sessions. Used in
`shadowMode` on everyone, expect false positives from third-party HUDs.

## Tests

31 mirage tests cover geometry (ray/AABB, ray/capsule, cones, clearance),
deterministic spawning, suspicion gating, TTL/caps, placement rejection, clean
hits, near misses, sustained aim, avoidance, legitimate pass-through, event
delivery, engine forwarding and the fallback path. Plus 2 core tests for
`reportServerEvidence` and 5 for the client `hidden` filter.

MIT
