import { ms } from "@martinsuii/strictly";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MirageMonitor, resolveMirageConfig } from "../dist/esm/index.js";
import type { Decoy, MirageEvent } from "../dist/esm/index.js";

class FakeClock {
  private current = 1_000;
  readonly now = (): number => this.current;
  advance(delta: number): this {
    this.current += delta;
    return this;
  }
}

const session = "session-1";

interface Evidence {
  readonly code: string;
  readonly weight: number;
}

const build = (
  options: {
    readonly score?: number;
    readonly config?: Parameters<typeof resolveMirageConfig>[0];
    readonly withEvidence?: boolean;
  } = {},
): {
  monitor: MirageMonitor;
  clock: FakeClock;
  events: MirageEvent[];
  evidence: Evidence[];
  telemetry: Evidence[];
} => {
  const clock = new FakeClock();
  const events: MirageEvent[] = [];
  const evidence: Evidence[] = [];
  const telemetry: Evidence[] = [];

  const host = {
    snapshot: () => ({ score: options.score ?? 0 }),
    ...(options.withEvidence === false
      ? {}
      : {
          reportServerEvidence: (_sessionId: unknown, input: Evidence) => {
            evidence.push({ code: input.code, weight: input.weight });
            return null;
          },
        }),
    recordSignal: (_sessionId: unknown, input: Evidence) => {
      telemetry.push({ code: input.code, weight: input.weight });
      return null;
    },
  };

  const monitor = new MirageMonitor({
    now: clock.now,
    engine: host as never,
    sink: (event) => events.push(event),
    config: {
      shadowMode: true,
      spawnIntervalMs: 0,
      ttlMs: 60_000,
      maxActive: 2,
      minRealDistance: 1,
      spawnDistanceMin: 6,
      spawnDistanceMax: 6,
      aimHoldMs: 100,
      kinds: ["entity"],
      ...options.config,
    },
  });

  return { monitor, clock, events, evidence, telemetry };
};

const id = "session-1" as never;
const origin = { x: 0, y: 0, z: 0 };

/** Aim from 5 units behind a decoy straight through its centre. */
const shotAt = (decoy: Decoy, offsetX = 0): { origin: typeof origin; direction: { x: number; y: number; z: number } } => {
  const centre = decoy.volume.kind === "capsule"
    ? {
        x: (decoy.volume.capsule.a.x + decoy.volume.capsule.b.x) / 2,
        y: (decoy.volume.capsule.a.y + decoy.volume.capsule.b.y) / 2,
        z: (decoy.volume.capsule.a.z + decoy.volume.capsule.b.z) / 2,
      }
    : decoy.volume.box.center;
  const from = { x: centre.x + offsetX, y: centre.y, z: centre.z - 5 };
  // Fire straight down +z so `offsetX` is a true parallel miss distance.
  const direction = { x: 0, y: 0, z: 5 };
  return { origin: from, direction };
};

describe("MirageMonitor spawning", () => {
  it("deploys hidden decoys in shadow mode", () => {
    const { monitor, clock } = build();
    const decoys = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) });
    assert.equal(decoys.length, 1);
    assert.equal(decoys[0]?.hidden, true);
    assert.match(decoys[0]?.id ?? "", /^mirage:session-1:0$/);
    assert.ok(decoys[0]?.expiresAt !== undefined);
  });

  it("does not deploy below the suspicion floor outside shadow mode", () => {
    const { monitor, clock } = build({
      score: 0,
      config: { shadowMode: false, suspicionFloor: 10 },
    });
    assert.equal(monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) }).length, 0);

    const hot = build({ score: 20, config: { shadowMode: false, suspicionFloor: 10 } });
    assert.equal(hot.monitor.decorate(id, { playerPosition: origin, at: ms(hot.clock.now()) }).length, 1);
  });

  it("respects maxActive and spawnIntervalMs", () => {
    const { monitor, clock } = build({ config: { maxActive: 2, spawnIntervalMs: 1_000 } });
    for (let i = 0; i < 6; i += 1) {
      clock.advance(500);
      monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) });
    }
    assert.equal(monitor.decoys(id).length, 2);
  });

  it("expires decoys after ttlMs", () => {
    const { monitor, clock } = build({
      config: { ttlMs: 1_000, maxActive: 1, spawnIntervalMs: 10_000 },
    });
    const first = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(first !== undefined);
    clock.advance(1_500);
    const after = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) });
    assert.equal(
      after.some((decoy) => decoy.id === first.id),
      false,
      "expired decoy must be gone",
    );
  });

  it("refuses placements too close to real entities", () => {
    const { monitor, clock } = build({ config: { minRealDistance: 25 } });
    const decoys = monitor.decorate(id, {
      playerPosition: origin,
      occupied: [origin],
      at: ms(clock.now()),
    });
    assert.equal(decoys.length, 0);
  });

  it("is deterministic for the same session", () => {
    const a = build();
    const b = build();
    const first = a.monitor.decorate(id, { playerPosition: origin, at: ms(a.clock.now()) });
    const second = b.monitor.decorate(id, { playerPosition: origin, at: ms(b.clock.now()) });
    assert.deepEqual(first[0]?.position, second[0]?.position);
  });

  it("clears decoys on despawnAll", () => {
    const { monitor, clock, events } = build();
    monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) });
    assert.equal(monitor.despawnAll(id), 1);
    assert.equal(monitor.decoys(id).length, 0);
    assert.equal(events.some((event) => event.type === "mirage.despawn"), true);
  });
});

describe("MirageMonitor detection", () => {
  it("flags a direct hit on an invisible decoy", () => {
    const { monitor, clock, evidence, telemetry } = build();
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);

    const signal = monitor.onShot(id, { ...shotAt(decoy), at: ms(clock.now()) });
    assert.equal(signal?.code, "mirage.hit");
    assert.equal(signal?.weight, 40);
    assert.equal(signal?.confidence, 1);
    assert.deepEqual(evidence[0], { code: "mirage.hit", weight: 40 });
    assert.deepEqual(telemetry, [], "server evidence must not fall back to client telemetry");
    assert.equal(monitor.decoys(id).length, 0, "hit decoy is removed");
  });

  it("ignores shots that miss", () => {
    const { monitor, clock, evidence } = build();
    monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) });
    const signal = monitor.onShot(id, {
      origin: { x: 100, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
      at: ms(clock.now()),
    });
    assert.equal(signal, null);
    assert.equal(evidence.length, 0);
  });

  it("treats a near miss as aim snap", () => {
    const { monitor, clock } = build({ config: { snapRadius: 0.8 } });
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);
    const signal = monitor.onShot(id, { ...shotAt(decoy, 0.6), at: ms(clock.now()) });
    assert.equal(signal?.code, "mirage.snap_aim");
    assert.equal(signal?.weight, 12);
  });

  it("detects sustained aim on a hidden decoy", () => {
    const { monitor, clock } = build();
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);
    const shot = shotAt(decoy);

    assert.equal(monitor.onAim(id, { ...shot, at: ms(clock.now()) }), null);
    clock.advance(150);
    const signal = monitor.onAim(id, { ...shot, at: ms(clock.now()) });
    assert.equal(signal?.code, "mirage.snap_aim");
    assert.equal(signal?.weight, 12);
  });

  it("resets the aim timer when the crosshair leaves the cone", () => {
    const { monitor, clock } = build();
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);
    const shot = shotAt(decoy);

    monitor.onAim(id, { ...shot, at: ms(clock.now()) });
    clock.advance(50);
    monitor.onAim(id, {
      origin: shot.origin,
      direction: { x: -shot.direction.x, y: 0, z: -shot.direction.z },
      at: ms(clock.now()),
    });
    clock.advance(100);
    assert.equal(monitor.onAim(id, { ...shot, at: ms(clock.now()) }), null);
  });

  it("detects repeated skirting of an invisible obstacle", () => {
    const { monitor, clock } = build({ config: { kinds: ["obstacle"] } });
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined && decoy.volume.kind === "aabb");
    const box = decoy.volume.box;
    const z = box.center.z + box.halfExtents.z + 0.5;

    const move = {
      from: { x: box.center.x - 3, y: box.center.y, z },
      to: { x: box.center.x + 3, y: box.center.y, z },
    };

    assert.equal(monitor.onMove(id, { ...move, at: ms(clock.now()) }), null);
    assert.equal(monitor.onMove(id, { ...move, at: ms(clock.now()) }), null);
    const signal = monitor.onMove(id, { ...move, at: ms(clock.now()) });
    assert.equal(signal?.code, "mirage.avoid");
    assert.equal(signal?.weight, 6);
  });

  it("ignores legitimate movement through the decoy volume", () => {
    const { monitor, clock } = build({ config: { kinds: ["obstacle"] } });
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined && decoy.volume.kind === "aabb");
    const box = decoy.volume.box;

    for (let i = 0; i < 5; i += 1) {
      const signal = monitor.onMove(id, {
        from: { x: box.center.x, y: box.center.y, z: box.center.z - 3 },
        to: { x: box.center.x, y: box.center.y, z: box.center.z + 3 },
        at: ms(clock.now()),
      });
      assert.equal(signal, null, "walking through must not be flagged");
    }
  });

  it("emits advisory events for signals", () => {
    const { monitor, clock, events } = build();
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);
    monitor.onShot(id, { ...shotAt(decoy), at: ms(clock.now()) });

    const signal = events.find((event) => event.type === "mirage.signal");
    assert.ok(signal !== undefined);
    assert.equal(signal?.advisory, true);
    assert.equal(signal?.source, "server");
    assert.equal(signal?.severity, "critical");
    assert.ok(signal?.decoyId?.startsWith("mirage:"));
  });

  it("falls back to recordSignal when the engine has no server-evidence API", () => {
    const { monitor, clock, telemetry, evidence } = build({ withEvidence: false });
    const decoy = monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) })[0];
    assert.ok(decoy !== undefined);
    monitor.onShot(id, { ...shotAt(decoy), at: ms(clock.now()) });
    assert.equal(evidence.length, 0);
    assert.equal(telemetry[0]?.code, "mirage.hit");
  });
});

describe("MirageMonitor configuration and lifecycle", () => {
  it("clamps invalid configuration", () => {
    const config = resolveMirageConfig({
      maxActive: -5,
      hitWeight: 999,
      aimConeDeg: 0,
      spawnDistanceMin: 20,
      spawnDistanceMax: 5,
      kinds: [],
    });
    assert.ok(config.maxActive >= 1);
    assert.equal(config.hitWeight, 100);
    assert.ok(config.aimConeDeg >= 0.1);
    assert.ok(config.spawnDistanceMax >= config.spawnDistanceMin);
    assert.deepEqual(config.kinds, ["entity"]);
    assert.equal(Object.isFrozen(config), true);
  });

  it("contains throwing listeners", () => {
    const clock = new FakeClock();
    const monitor = new MirageMonitor({
      now: clock.now,
      config: { shadowMode: true, spawnIntervalMs: 0, kinds: ["entity"] },
      sink: () => {
        throw new Error("sink exploded");
      },
    });
    const received: string[] = [];
    monitor.on((event) => received.push(event.type));
    assert.doesNotThrow(() => monitor.decorate(id, { playerPosition: origin, at: ms(clock.now()) }));
    assert.ok(received.includes("mirage.spawn"));
  });

  it("disposes cleanly and refuses further work", () => {
    const { monitor } = build();
    monitor.dispose();
    monitor.dispose();
    assert.equal(monitor.isDisposed, true);
    assert.equal(monitor.decorate(id, { playerPosition: origin }).length, 0);
    assert.equal(monitor.onShot(id, { origin, direction: { x: 0, y: 0, z: 1 } }), null);
    assert.throws(() => monitor.attach({}), /disposed/);
  });
});
