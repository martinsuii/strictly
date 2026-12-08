/**
 * Public types for `strictly-mirage`.
 *
 * Mirage deploys short-lived canary entities with real hitboxes that the
 * official client hides. Cheats that enumerate entities or aim at invisible
 * targets reveal themselves; the monitor reports that as *server-observed*
 * evidence to the core engine.
 *
 * @packageDocumentation
 */

import type {
  JsonObject,
  Milliseconds,
  ServerEvidence,
  SessionId,
  TelemetrySignal,
} from "@martinsuii/strictly";
import type { Aabb, Capsule, Vec3 } from "./geometry.js";

/** Kind of canary to deploy. */
export type DecoyKind = "entity" | "obstacle" | "pickup";

/** A live decoy. Merged into outbound world state by the host. */
export interface Decoy {
  /** Unique, prefixed id (`mirage:<session>:<n>`). Never collide with real ids. */
  readonly id: string;
  readonly kind: DecoyKind;
  readonly position: Vec3;
  /** Optional deterministic drift, for tracking detection. */
  readonly velocity: Vec3;
  /** Hitbox used for shot tests. */
  readonly volume:
    | { readonly kind: "aabb"; readonly box: Aabb }
    | { readonly kind: "capsule"; readonly capsule: Capsule };
  readonly spawnedAt: Milliseconds;
  readonly expiresAt: Milliseconds;
  /**
   * Authoritative "do not render me" flag. The official client must drop these
   * entities from rendering, collision, aim assist, audio and UI.
   */
  readonly hidden: true;
}

/** Signal codes emitted by mirage. */
export type MirageSignalCode = "mirage.hit" | "mirage.snap_aim" | "mirage.avoid";

/** One detection. */
export interface MirageSignal {
  readonly code: MirageSignalCode;
  readonly weight: number;
  readonly confidence: number;
  readonly message: string;
  readonly decoyId: string;
  readonly detail: JsonObject;
}

/** Event types. */
export type MirageEventType = "mirage.signal" | "mirage.spawn" | "mirage.despawn";

/** Advisory event delivered to hosts. */
export interface MirageEvent {
  readonly type: MirageEventType;
  readonly at: Milliseconds;
  readonly sessionId: SessionId;
  readonly code: string;
  readonly message: string;
  readonly severity: "info" | "notice" | "warn" | "critical";
  readonly source: "server";
  readonly advisory: true;
  readonly decoyId: string | null;
  readonly signal: MirageSignal | null;
  readonly detail: JsonObject;
}

/** Receiver for {@link MirageEvent}s. */
export type MirageEventSink = (event: MirageEvent) => void;

/** Tunable configuration. */
export interface MirageConfig {
  /** Deploy only when the session's suspicion score is at least this. @default 6 */
  readonly suspicionFloor: number;
  /** Deploy for every session regardless of score (measure false positives). @default false */
  readonly shadowMode: boolean;
  /** Maximum concurrent decoys per session. @default 3 */
  readonly maxActive: number;
  /** Decoy lifetime in milliseconds. @default 20_000 */
  readonly ttlMs: number;
  /** Minimum time between spawns. @default 4_000 */
  readonly spawnIntervalMs: number;
  /** Nearest spawn distance from the player. @default 6 */
  readonly spawnDistanceMin: number;
  /** Farthest spawn distance from the player. @default 18 */
  readonly spawnDistanceMax: number;
  /** Never spawn within this distance of a real entity. @default 25 */
  readonly minRealDistance: number;
  /** Kinds to deploy. @default ["entity", "obstacle", "pickup"] */
  readonly kinds: readonly DecoyKind[];
  /** Suspicion weight for a confirmed hit. @default 40 */
  readonly hitWeight: number;
  /** Suspicion weight for a sustained aim at a hidden decoy. @default 12 */
  readonly snapAimWeight: number;
  /** Suspicion weight for repeatedly skirting an invisible obstacle. @default 6 */
  readonly avoidWeight: number;
  /** Aim cone half-angle in degrees. @default 4 */
  readonly aimConeDeg: number;
  /** How long aim must stay in the cone before signalling. @default 250 */
  readonly aimHoldMs: number;
  /** Ray-to-decoy distance treated as a near-miss (aim snap). @default 0.4 */
  readonly snapRadius: number;
  /** Consecutive skirting samples before an avoidance signal. @default 3 */
  readonly avoidSkirts: number;
  /** Forward signals to the core engine. @default true */
  readonly forwardToEngine: boolean;
}

/** Defaults, tuned to be quiet and bounded. */
export const defaultMirageConfig: MirageConfig = Object.freeze({
  suspicionFloor: 6,
  shadowMode: false,
  maxActive: 3,
  ttlMs: 20_000,
  spawnIntervalMs: 4_000,
  spawnDistanceMin: 6,
  spawnDistanceMax: 18,
  minRealDistance: 25,
  kinds: Object.freeze(["entity", "obstacle", "pickup"] as const),
  hitWeight: 40,
  snapAimWeight: 12,
  avoidWeight: 6,
  aimConeDeg: 4,
  aimHoldMs: 250,
  snapRadius: 0.4,
  avoidSkirts: 3,
  forwardToEngine: true,
});

const clampNumber = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;

/** Merge and clamp configuration; result is frozen. */
export const resolveMirageConfig = (input: Partial<MirageConfig> = {}): MirageConfig => {
  const merged = { ...defaultMirageConfig, ...input };
  return Object.freeze({
    ...merged,
    suspicionFloor: Math.max(0, merged.suspicionFloor),
    maxActive: Math.round(clampNumber(merged.maxActive, 1, 32)),
    ttlMs: Math.max(250, merged.ttlMs),
    spawnIntervalMs: Math.max(0, merged.spawnIntervalMs),
    spawnDistanceMin: Math.max(0, merged.spawnDistanceMin),
    spawnDistanceMax: Math.max(merged.spawnDistanceMin, merged.spawnDistanceMax),
    minRealDistance: Math.max(0, merged.minRealDistance),
    kinds: Object.freeze(
      merged.kinds.length > 0 ? [...merged.kinds] : (["entity"] as readonly DecoyKind[]),
    ),
    hitWeight: clampNumber(merged.hitWeight, 0, 100),
    snapAimWeight: clampNumber(merged.snapAimWeight, 0, 100),
    avoidWeight: clampNumber(merged.avoidWeight, 0, 100),
    aimConeDeg: clampNumber(merged.aimConeDeg, 0.1, 60),
    aimHoldMs: Math.max(0, merged.aimHoldMs),
    snapRadius: Math.max(0, merged.snapRadius),
    avoidSkirts: Math.round(clampNumber(merged.avoidSkirts, 1, 64)),
  });
};

/** Host context for {@link MirageMonitor.decorate}. */
export interface DecorateContext {
  /** Current player position; decoys are placed around it. */
  readonly playerPosition?: Vec3;
  /** Positions of real entities to avoid (players, NPCs, objectives). */
  readonly occupied?: readonly Vec3[];
  /** Suspicion score override; defaults to `engine.snapshot().score`. */
  readonly suspicion?: number;
  /** Server timestamp override. */
  readonly at?: Milliseconds;
}

/** Authoritative shot, supplied by the host when a shot resolves. */
export interface ShotInput {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Maximum shot distance. @default 512 */
  readonly maxDistance?: number;
  readonly at?: Milliseconds;
}

/** Aim direction sample (optional; enables `mirage.snap_aim`). */
export interface AimInput {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly at?: Milliseconds;
}

/** Movement sample, supplied after movement validation. */
export interface MoveInput {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly at?: Milliseconds;
}

/**
 * Structural slice of `StrictlyEngine` used by mirage.
 *
 * A real engine satisfies this for any `TState`.
 */
export interface MirageEngineHost {
  reportServerEvidence?(
    sessionId: SessionId,
    evidence: ServerEvidence,
    at?: number,
  ): unknown;
  recordSignal?(sessionId: SessionId, signal: TelemetrySignal, at?: number): unknown;
  snapshot?(sessionId: SessionId): { readonly score: number } | null;
  on?(sink: (event: { readonly type: string; readonly sessionId: SessionId | null }) => void): () => void;
}

/** Options for {@link MirageMonitor}. */
export interface MirageMonitorOptions {
  readonly config?: Partial<MirageConfig>;
  readonly now?: () => number;
  readonly sink?: MirageEventSink;
  /** Attach to a core engine immediately. */
  readonly engine?: MirageEngineHost;
  /** Map a session to the player id used for deterministic seeding. */
  readonly playerFor?: (sessionId: SessionId) => string;
}
