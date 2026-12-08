/**
 * `@martinsuii/strictly-mirage` — invisible canary decoys.
 *
 * Deploy hidden entities with real hitboxes for sessions that are already
 * suspicious. Cheats that enumerate entities (ESP/wallhack) or snap at invisible
 * targets reveal themselves; every detection is reported to the core engine as
 * server-observed evidence for the host to act on.
 *
 * Mirage never bans, never blocks movement, and never absorbs damage.
 *
 * @example
 * ```ts
 * import { StrictlyEngine } from "@martinsuii/strictly";
 * import { MirageMonitor } from "@martinsuii/strictly-mirage";
 *
 * const engine = new StrictlyEngine<PlayerState>({ physics: { positionOf: (s) => s } });
 * const mirage = new MirageMonitor({ engine });
 *
 * // once per broadcast
 * const canaries = mirage.decorate(sessionId, {
 *   playerPosition: state.position,
 *   occupied: otherPlayers.map((p) => p.position),
 * });
 * socket.send(JSON.stringify({ ...state, entities: [...state.entities, ...canaries] }));
 *
 * // when an authoritative shot resolves
 * mirage.onShot(sessionId, { origin: eye, direction: aim });
 * ```
 *
 * @packageDocumentation
 */

export {
  add,
  angleBetweenDeg,
  clamp,
  closestSegmentSegment,
  distance,
  distancePointToAabb,
  distanceRayToPoint,
  dot,
  length,
  lengthSq,
  normalize,
  pointAt,
  pointWithinCone,
  rayAabb,
  rayCapsule,
  rayVolume,
  scale,
  segmentDistanceToAabb,
  sub,
  volumeCenter,
} from "./geometry.js";
export type { Aabb, Capsule, Ray, Vec3, Volume } from "./geometry.js";

export {
  advanceDecoy,
  choosePlacement,
  createDecoy,
  decoyCenter,
  entityVolume,
  hashString,
  mulberry32,
  obstacleVolume,
  pickupVolume,
} from "./spawner.js";

export {
  defaultMirageConfig,
  resolveMirageConfig,
} from "./types.js";
export type {
  AimInput,
  Decoy,
  DecoyKind,
  DecorateContext,
  MirageConfig,
  MirageEngineHost,
  MirageEvent,
  MirageEventSink,
  MirageEventType,
  MirageMonitorOptions,
  MirageSignal,
  MirageSignalCode,
  MoveInput,
  ShotInput,
} from "./types.js";

export { MirageMonitor } from "./monitor.js";
