/**
 * Vector and intersection geometry for mirage hitboxes.
 *
 * All functions are pure, allocation-light, and deterministic. The detection
 * path only needs "did this ray touch that volume" and "is this point inside a
 * cone", so the implementations favour clarity over micro-optimisation.
 *
 * @packageDocumentation
 */

/** A world-space position (re-exported from the core engine). */
export type { Vec3 } from "@martinsuii/strictly";

import type { Vec3 } from "@martinsuii/strictly";

/** Ray with a unit-length-or-any direction; distance is measured in `t`. */
export interface Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** Axis-aligned box, centred at `center`. */
export interface Aabb {
  readonly center: Vec3;
  readonly halfExtents: Vec3;
}

/** Capsule between two points with a radius. */
export interface Capsule {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly radius: number;
}

/** Any decoy volume. */
export type Volume =
  | { readonly kind: "aabb"; readonly box: Aabb }
  | { readonly kind: "capsule"; readonly capsule: Capsule };

/** Add two vectors. */
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

/** Subtract two vectors. */
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** Scale a vector. */
export const scale = (a: Vec3, factor: number): Vec3 => ({
  x: a.x * factor,
  y: a.y * factor,
  z: a.z * factor,
});

/** Dot product. */
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** Squared length. */
export const lengthSq = (a: Vec3): number => dot(a, a);

/** Euclidean length. */
export const length = (a: Vec3): number => Math.sqrt(lengthSq(a));

/** Distance between two points. */
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));

/** Normalise a vector; returns a zero vector for zero input. */
export const normalize = (a: Vec3): Vec3 => {
  const len = length(a);
  return len === 0 ? { x: 0, y: 0, z: 0 } : scale(a, 1 / len);
};

/** Point at `t` along a ray. */
export const pointAt = (ray: Ray, t: number): Vec3 => add(ray.origin, scale(ray.direction, t));

/** Clamp a number into `[min, max]`. */
export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/** Centre point of a volume. */
export const volumeCenter = (volume: Volume): Vec3 =>
  volume.kind === "aabb"
    ? volume.box.center
    : scale(add(volume.capsule.a, volume.capsule.b), 0.5);

/**
 * Ray/AABB intersection (slab method).
 *
 * @returns Distance `t` along the ray to first entry, or `null` when missed.
 */
export const rayAabb = (ray: Ray, box: Aabb, maxDistance = Number.POSITIVE_INFINITY): number | null => {
  let tMin = 0;
  let tMax = maxDistance;

  for (const axis of AXES) {
    const origin = ray.origin[axis];
    const direction = ray.direction[axis];
    const half = box.halfExtents[axis];
    const center = box.center[axis];

    if (Math.abs(direction) < 1e-9) {
      if (origin < center - half || origin > center + half) return null;
      continue;
    }

    const inverse = 1 / direction;
    let near = (center - half - origin) * inverse;
    let far = (center + half - origin) * inverse;
    if (near > far) [near, far] = [far, near];

    if (near > tMin) tMin = near;
    if (far < tMax) tMax = far;
    if (tMin > tMax) return null;
  }

  return tMin >= 0 ? tMin : tMax >= 0 ? 0 : null;
};

/** Closest points between two segments (Ericson, Real-Time Collision Detection). */
export const closestSegmentSegment = (
  p1: Vec3,
  q1: Vec3,
  p2: Vec3,
  q2: Vec3,
): { s: number; t: number; distanceSq: number } => {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const EPSILON = 1e-9;

  let s: number;
  let t: number;

  if (a <= EPSILON && e <= EPSILON) {
    s = 0;
    t = 0;
  } else if (a <= EPSILON) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= EPSILON) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denominator = a * e - b * b;
      s = denominator !== 0 ? clamp((b * f - c * e) / denominator, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }

  const closest1 = add(p1, scale(d1, s));
  const closest2 = add(p2, scale(d2, t));
  const delta = sub(closest1, closest2);
  return { s, t, distanceSq: dot(delta, delta) };
};

/**
 * Ray/capsule intersection, approximated by the closest approach between the
 * ray segment and the capsule axis. Exact enough for canary hitboxes and
 * branch-free on the hot path.
 */
export const rayCapsule = (
  ray: Ray,
  capsule: Capsule,
  maxDistance = Number.POSITIVE_INFINITY,
): number | null => {
  // A non-finite endpoint turns the segment math into NaN, so cap it.
  const limit = Number.isFinite(maxDistance) ? maxDistance : 1e6;
  const end = pointAt(ray, limit);
  const closest = closestSegmentSegment(ray.origin, end, capsule.a, capsule.b);
  if (closest.distanceSq > capsule.radius * capsule.radius) return null;
  return closest.s * limit;
};

/** Intersect a ray with any volume. */
export const rayVolume = (ray: Ray, volume: Volume, maxDistance = Number.POSITIVE_INFINITY): number | null =>
  volume.kind === "aabb"
    ? rayAabb(ray, volume.box, maxDistance)
    : rayCapsule(ray, volume.capsule, maxDistance);

/** Angle between two directions, in degrees. */
export const angleBetweenDeg = (a: Vec3, b: Vec3): number => {
  const na = normalize(a);
  const nb = normalize(b);
  const cosine = clamp(dot(na, nb), -1, 1);
  return (Math.acos(cosine) * 180) / Math.PI;
};

/** `true` when `point` lies inside a cone from `origin` along `direction`. */
export const pointWithinCone = (
  origin: Vec3,
  direction: Vec3,
  point: Vec3,
  coneDeg: number,
): boolean => angleBetweenDeg(direction, sub(point, origin)) <= coneDeg;

/** Distance from a point to an AABB (0 when inside). */
/** Closest distance from a ray (bounded by `maxDistance`) to a point. */
export const distanceRayToPoint = (
  ray: Ray,
  point: Vec3,
  maxDistance = Number.POSITIVE_INFINITY,
): number => {
  const direction = normalize(ray.direction);
  const projected = dot(sub(point, ray.origin), direction);
  const t = clamp(projected, 0, maxDistance);
  return distance(point, add(ray.origin, scale(direction, t)));
};

export const distancePointToAabb = (point: Vec3, box: Aabb): number => {
  const dx = Math.max(Math.abs(point.x - box.center.x) - box.halfExtents.x, 0);
  const dy = Math.max(Math.abs(point.y - box.center.y) - box.halfExtents.y, 0);
  const dz = Math.max(Math.abs(point.z - box.center.z) - box.halfExtents.z, 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

/**
 * Minimum distance between a segment and an AABB.
 *
 * Sampled (default 32 steps) rather than solved analytically: avoidance is a
 * low-weight heuristic and determinism matters more than sub-millimetre
 * accuracy here.
 */
export const segmentDistanceToAabb = (from: Vec3, to: Vec3, box: Aabb, samples = 32): number => {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= samples; i += 1) {
    const point = add(from, scale(sub(to, from), i / samples));
    const distance = distancePointToAabb(point, box);
    if (distance < best) best = distance;
  }
  return best;
};

const AXES = ["x", "y", "z"] as const;
