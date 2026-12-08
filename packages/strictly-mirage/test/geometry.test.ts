import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  closestSegmentSegment,
  distancePointToAabb,
  distanceRayToPoint,
  pointWithinCone,
  rayAabb,
  rayCapsule,
  segmentDistanceToAabb,
} from "../dist/esm/index.js";
import type { Aabb, Capsule, Ray } from "../dist/esm/index.js";

const box: Aabb = { center: { x: 0, y: 1, z: 0 }, halfExtents: { x: 0.5, y: 1, z: 0.5 } };
const capsule: Capsule = { a: { x: 0, y: 0, z: 0 }, b: { x: 0, y: 2, z: 0 }, radius: 0.5 };
const ray = (origin: [number, number, number], direction: [number, number, number]): Ray => ({
  origin: { x: origin[0], y: origin[1], z: origin[2] },
  direction: { x: direction[0], y: direction[1], z: direction[2] },
});

describe("rayAabb", () => {
  it("hits a box straight ahead", () => {
    const t = rayAabb(ray([0, 1, -5], [0, 0, 1]), box);
    assert.ok(t !== null && Math.abs(t - 4.5) < 1e-9);
  });

  it("misses when offset", () => {
    assert.equal(rayAabb(ray([3, 1, -5], [0, 0, 1]), box), null);
  });

  it("misses when pointing away", () => {
    assert.equal(rayAabb(ray([0, 1, -5], [0, 0, -1]), box), null);
  });

  it("respects max distance", () => {
    assert.equal(rayAabb(ray([0, 1, -5], [0, 0, 1]), box, 2), null);
  });

  it("handles rays parallel to an axis", () => {
    const parallel = rayAabb(ray([0.2, 1, -5], [0, 1, 0]), box);
    assert.equal(parallel, null, "starts outside the slab");
  });
});

describe("rayCapsule", () => {
  it("hits the capsule core", () => {
    assert.notEqual(rayCapsule(ray([0, 1, -5], [0, 0, 1]), capsule), null);
  });

  it("hits near the surface but not outside the radius", () => {
    assert.notEqual(rayCapsule(ray([0.49, 1, -5], [0, 0, 1]), capsule), null);
    assert.equal(rayCapsule(ray([0.51, 1, -5], [0, 0, 1]), capsule), null);
  });

  it("misses above and below", () => {
    assert.equal(rayCapsule(ray([0, 3, -5], [0, 0, 1]), capsule), null);
    assert.equal(rayCapsule(ray([0, -2, -5], [0, 0, 1]), capsule), null);
  });
});

describe("angles and distances", () => {
  it("detects points inside a cone", () => {
    const origin = { x: 0, y: 0, z: 0 };
    const direction = { x: 0, y: 0, z: 1 };
    assert.equal(pointWithinCone(origin, direction, { x: 0, y: 0, z: 10 }, 5), true);
    assert.equal(pointWithinCone(origin, direction, { x: 5, y: 0, z: 10 }, 5), false);
  });

  it("measures ray-to-point distance", () => {
    const distance = distanceRayToPoint({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }, { x: 0.3, y: 0, z: 5 });
    assert.ok(Math.abs(distance - 0.3) < 1e-9);
  });

  it("computes segment-to-box clearance", () => {
    assert.equal(segmentDistanceToAabb({ x: 0, y: 1, z: -5 }, { x: 0, y: 1, z: 5 }, box), 0);
    const skirt = segmentDistanceToAabb({ x: -3, y: 1, z: 1.1 }, { x: 3, y: 1, z: 1.1 }, box);
    assert.ok(Math.abs(skirt - 0.6) < 1e-6, `expected 0.6, got ${skirt}`);
    assert.equal(distancePointToAabb({ x: 0, y: 1, z: 0 }, box), 0);
  });

  it("finds closest points between segments", () => {
    const result = closestSegmentSegment(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
    );
    assert.ok(Math.abs(Math.sqrt(result.distanceSq) - 1) < 1e-9);
  });
});
