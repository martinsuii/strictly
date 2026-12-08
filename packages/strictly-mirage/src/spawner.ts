/**
 * Decoy construction and placement.
 *
 * Placement is deterministic per session seed + spawn counter, so repeated calls
 * with the same inputs produce the same decoys (important for idempotent world
 * broadcasts and for tests).
 *
 * @packageDocumentation
 */

import type { Milliseconds } from "@martinsuii/strictly";

import { add, normalize, scale } from "./geometry.js";
import type { Aabb, Capsule, Vec3 } from "./geometry.js";
import type { Decoy, DecoyKind, MirageConfig } from "./types.js";

/** Deterministic 32-bit hash for seeding. */
export const hashString = (value: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/** Small, fast PRNG (mulberry32). */
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** Humanoid capsule: ~1.8 units tall, 0.45 radius. */
export const entityVolume = (position: Vec3): Extract<Decoy["volume"], { kind: "capsule" }> => ({
  kind: "capsule",
  capsule: {
    a: { x: position.x, y: position.y + 0.1, z: position.z },
    b: { x: position.x, y: position.y + 1.7, z: position.z },
    radius: 0.45,
  } satisfies Capsule,
});

/** Crate-like obstacle volume. */
export const obstacleVolume = (position: Vec3): Extract<Decoy["volume"], { kind: "aabb" }> => ({
  kind: "aabb",
  box: {
    center: { x: position.x, y: position.y + 1, z: position.z },
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
  } satisfies Aabb,
});

/** Floating pickup volume. */
export const pickupVolume = (position: Vec3): Extract<Decoy["volume"], { kind: "aabb" }> => ({
  kind: "aabb",
  box: {
    center: { x: position.x, y: position.y + 0.6, z: position.z },
    halfExtents: { x: 0.3, y: 0.3, z: 0.3 },
  } satisfies Aabb,
});

/** Centre used for aim/avoidance tests. */
export const decoyCenter = (decoy: Decoy): Vec3 =>
  decoy.volume.kind === "aabb"
    ? decoy.volume.box.center
    : scale(add(decoy.volume.capsule.a, decoy.volume.capsule.b), 0.5);

const volumeFor = (kind: DecoyKind, position: Vec3): Decoy["volume"] => {
  switch (kind) {
    case "entity":
      return entityVolume(position);
    case "obstacle":
      return obstacleVolume(position);
    case "pickup":
      return pickupVolume(position);
  }
};

/**
 * Pick a placement around the player that is far enough from real entities.
 *
 * Returns `null` when no valid position is found within the attempt budget.
 */
export const choosePlacement = (
  rng: () => number,
  playerPosition: Vec3,
  occupied: readonly Vec3[],
  config: MirageConfig,
): Vec3 | null => {
  const attempts = 12;
  for (let i = 0; i < attempts; i += 1) {
    const angle = rng() * Math.PI * 2;
    const distance =
      config.spawnDistanceMin + rng() * Math.max(0, config.spawnDistanceMax - config.spawnDistanceMin);
    const candidate: Vec3 = {
      x: playerPosition.x + Math.cos(angle) * distance,
      y: playerPosition.y,
      z: playerPosition.z + Math.sin(angle) * distance,
    };

    let valid = true;
    for (const position of occupied) {
      const dx = position.x - candidate.x;
      const dy = position.y - candidate.y;
      const dz = position.z - candidate.z;
      if (dx * dx + dy * dy + dz * dz < config.minRealDistance * config.minRealDistance) {
        valid = false;
        break;
      }
    }
    if (valid) return candidate;
  }
  return null;
};

/** Build a decoy from a placement decision. */
export const createDecoy = (options: {
  readonly id: string;
  readonly kind: DecoyKind;
  readonly position: Vec3;
  readonly rng: () => number;
  readonly at: Milliseconds;
  readonly config: MirageConfig;
}): Decoy => {
  const { id, kind, position, rng, at, config } = options;
  // 50 % of canaries drift slowly, which makes tracking detectable.
  const moving = rng() < 0.5;
  const speed = moving ? 0.6 + rng() * 0.8 : 0;
  const heading = rng() * Math.PI * 2;
  const velocity = moving
    ? normalize({ x: Math.cos(heading), y: 0, z: Math.sin(heading) })
    : { x: 0, y: 0, z: 0 };

  return {
    id,
    kind,
    position,
    velocity: scale(velocity, speed),
    volume: volumeFor(kind, position),
    spawnedAt: at,
    expiresAt: (at + config.ttlMs) as Milliseconds,
    hidden: true,
  };
};

/** Advance a decoy by `dtMs` of drift (deterministic, bounded). */
export const advanceDecoy = (decoy: Decoy, dtMs: number): Decoy => {
  if (decoy.velocity.x === 0 && decoy.velocity.y === 0 && decoy.velocity.z === 0) {
    return decoy;
  }
  const dt = Math.max(0, dtMs) / 1000;
  const position = add(decoy.position, scale(decoy.velocity, dt));
  return {
    ...decoy,
    position,
    volume: volumeFor(decoy.kind, position),
  };
};
