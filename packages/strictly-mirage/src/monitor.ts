/**
 * `MirageMonitor` — canary deployment and detection.
 *
 * The host calls `decorate()` once per world broadcast to obtain the hidden
 * canaries for a session, and feeds authoritative shots / aim samples / movement
 * back in. Hits are reported to the core engine as **server-observed** evidence
 * through `reportServerEvidence()` (falling back to `recordSignal()` when an
 * older engine is attached).
 *
 * Mirage never bans, never blocks movement, and never absorbs damage.
 *
 * @packageDocumentation
 */

import { ms } from "@martinsuii/strictly";
import type { SessionId } from "@martinsuii/strictly";

import {
  distance,
  distanceRayToPoint,
  normalize,
  pointWithinCone,
  rayVolume,
  segmentDistanceToAabb,
} from "./geometry.js";
import type { Ray, Vec3 } from "./geometry.js";
import {
  advanceDecoy,
  choosePlacement,
  createDecoy,
  decoyCenter,
  hashString,
  mulberry32,
} from "./spawner.js";
import type {
  AimInput,
  Decoy,
  DecorateContext,
  MirageConfig,
  MirageEngineHost,
  MirageEvent,
  MirageEventSink,
  MirageMonitorOptions,
  MirageSignal,
  MirageSignalCode,
  MoveInput,
  ShotInput,
} from "./types.js";
import { resolveMirageConfig } from "./types.js";

/** Per-session canary state. */
interface SessionState {
  readonly seed: number;
  readonly rng: () => number;
  decoys: Decoy[];
  spawnCount: number;
  lastSpawnAt: number;
  lastTickAt: number;
  /** Decoy id → timestamp when aim first entered the cone. */
  readonly aimSince: Map<string, number>;
  /** Decoy id → consecutive skirting samples. */
  readonly skirts: Map<string, number>;
}

/** Default maximum shot distance in world units. */
const DEFAULT_SHOT_DISTANCE = 512;

/** Distance within which a movement segment counts as "skirting" an obstacle. */
const SKIRT_MARGIN = 0.75;

/**
 * Canary decoy monitor.
 *
 * @example
 * ```ts
 * const mirage = new MirageMonitor({ engine, sessionFor });
 *
 * // once per broadcast
 * const canaries = mirage.decorate(sessionId, { playerPosition, occupied });
 * broadcast({ ...state, entities: [...realEntities, ...canaries] });
 *
 * // when a shot resolves
 * mirage.onShot(sessionId, { origin, direction });
 * ```
 */
export class MirageMonitor {
  private readonly config: MirageConfig;
  private readonly now: () => number;
  private readonly listeners = new Set<MirageEventSink>();
  private readonly recentEvents: MirageEvent[] = [];
  private readonly sessions = new Map<string, SessionState>();

  private engine: MirageEngineHost | null = null;
  private detachEngine: (() => void) | null = null;
  private playerFor: ((sessionId: SessionId) => string) | null = null;
  private disposed = false;

  constructor(options: MirageMonitorOptions = {}) {
    this.config = resolveMirageConfig(options.config ?? {});
    this.now = options.now ?? (() => Date.now());
    if (options.sink !== undefined) this.listeners.add(options.sink);
    if (options.playerFor !== undefined) this.playerFor = options.playerFor;
    if (options.engine !== undefined) this.attach(options.engine);
  }

  /** Resolved configuration. */
  get configView(): MirageConfig {
    return this.config;
  }

  /** Number of tracked sessions. */
  get sessionCount(): number {
    return this.sessions.size;
  }

  /** `true` once disposed. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  // -------------------------------------------------------------------------
  // Engine integration
  // -------------------------------------------------------------------------

  /**
   * Attach to a core engine for evidence forwarding and session cleanup.
   *
   * @returns Idempotent detach function.
   */
  attach(engine: MirageEngineHost): () => void {
    this.assertNotDisposed();
    this.detachEngine?.();
    this.engine = engine;
    this.detachEngine =
      engine.on?.((event) => {
        if (event.type === "session_evicted" && event.sessionId !== null) {
          this.sessions.delete(event.sessionId);
        }
      }) ?? null;

    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      this.detachEngine?.();
      this.detachEngine = null;
      if (this.engine === engine) this.engine = null;
    };
  }

  /** Stop forwarding evidence to the engine. */
  detach(): void {
    this.detachEngine?.();
    this.detachEngine = null;
    this.engine = null;
  }

  // -------------------------------------------------------------------------
  // Canary lifecycle
  // -------------------------------------------------------------------------

  /**
   * Advance canaries for a session and return the ones to merge into the
   * outbound world state.
   *
   * Spawning is gated by `suspicionFloor` (or `shadowMode`) and rate limited by
   * `spawnIntervalMs`; expiry is automatic.
   */
  decorate(sessionId: SessionId, context: DecorateContext = {}): readonly Decoy[] {
    if (this.disposed) return EMPTY;

    const at = context.at ?? ms(this.now());
    const state = this.stateFor(sessionId);
    const dt = Math.max(0, at - state.lastTickAt);
    state.lastTickAt = at;

    if (dt > 0) {
      state.decoys = state.decoys.map((decoy) => advanceDecoy(decoy, dt));
    }

    this.expire(state, at);

    const suspicion =
      context.suspicion ??
      this.engine?.snapshot?.(sessionId)?.score ??
      0;
    const allowed = this.config.shadowMode || suspicion >= this.config.suspicionFloor;

    if (
      allowed &&
      state.decoys.length < this.config.maxActive &&
      at - state.lastSpawnAt >= this.config.spawnIntervalMs
    ) {
      state.lastSpawnAt = at;
      const placement = choosePlacement(
        state.rng,
        context.playerPosition ?? ORIGIN,
        context.occupied ?? EMPTY_POSITIONS,
        this.config,
      );
      if (placement !== null) {
        const kind = this.config.kinds[Math.floor(state.rng() * this.config.kinds.length)] ?? "entity";
        const decoy = createDecoy({
          id: `mirage:${sessionId}:${state.spawnCount}`,
          kind,
          position: placement,
          rng: state.rng,
          at,
          config: this.config,
        });
        state.spawnCount += 1;
        state.decoys.push(decoy);
        this.emit({
          type: "mirage.spawn",
          at,
          sessionId,
          code: "mirage.spawn",
          message: "Decoy deployed",
          severity: "info",
          source: "server",
          advisory: true,
          decoyId: decoy.id,
          signal: null,
          detail: {
            kind,
            position: { x: placement.x, y: placement.y, z: placement.z },
            suspicion,
          },
        });
      }
    }

    return state.decoys.slice();
  }

  /** Live decoys for a session (no spawning side effects). */
  decoys(sessionId: SessionId): readonly Decoy[] {
    return this.sessions.get(sessionId)?.decoys.slice() ?? EMPTY;
  }

  /** Remove every decoy for a session (round end, reset). */
  despawnAll(sessionId: SessionId): number {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return 0;
    const count = state.decoys.length;
    state.decoys = [];
    state.aimSince.clear();
    state.skirts.clear();
    if (count > 0) {
      this.emit({
        type: "mirage.despawn",
        at: ms(this.now()),
        sessionId,
        code: "mirage.despawn",
        message: "Decoys cleared",
        severity: "info",
        source: "server",
        advisory: true,
        decoyId: null,
        signal: null,
        detail: { count },
      });
    }
    return count;
  }

  // -------------------------------------------------------------------------
  // Detection
  // -------------------------------------------------------------------------

  /**
   * Evaluate an authoritative shot against the session's canaries.
   *
   * A hit is strong evidence; a near-miss within `snapRadius` is weaker aim
   * evidence. The canary is removed after a confirmed hit.
   */
  onShot(sessionId: SessionId, shot: ShotInput): MirageSignal | null {
    if (this.disposed) return null;
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.decoys.length === 0) return null;

    const at = shot.at ?? ms(this.now());
    const maxDistance = shot.maxDistance ?? DEFAULT_SHOT_DISTANCE;
    const ray: Ray = { origin: shot.origin, direction: normalize(shot.direction) };

    let hit: { decoy: Decoy; t: number } | null = null;
    for (const decoy of state.decoys) {
      const t = rayVolume(ray, decoy.volume, maxDistance);
      if (t !== null && (hit === null || t < hit.t)) hit = { decoy, t };
    }

    if (hit !== null) {
      const hitId = hit.decoy.id;
      state.decoys = state.decoys.filter((decoy) => decoy.id !== hitId);
      state.aimSince.delete(hitId);
      state.skirts.delete(hitId);
      return this.signal(sessionId, at, {
        code: "mirage.hit",
        weight: this.config.hitWeight,
        confidence: 1,
        message: "Player shot an invisible decoy with no legitimate target",
        decoyId: hit.decoy.id,
        detail: {
          kind: hit.decoy.kind,
          distance: round2(hit.t),
          position: { x: hit.decoy.position.x, y: hit.decoy.position.y, z: hit.decoy.position.z },
        },
      });
    }

    let near: { decoy: Decoy; distance: number } | null = null;
    for (const decoy of state.decoys) {
      const gap = distanceRayToPoint(ray, decoyCenter(decoy), maxDistance);
      if (gap <= this.config.snapRadius && (near === null || gap < near.distance)) {
        near = { decoy, distance: gap };
      }
    }

    if (near !== null) {
      return this.signal(sessionId, at, {
        code: "mirage.snap_aim",
        weight: this.config.snapAimWeight,
        confidence: 1 - near.distance / Math.max(this.config.snapRadius, 1e-6),
        message: "Shot passed within snap distance of an invisible decoy",
        decoyId: near.decoy.id,
        detail: { gap: round2(near.distance), kind: near.decoy.kind },
      });
    }

    return null;
  }

  /**
   * Feed an aim sample. When the crosshair stays on a hidden canary for
   * `aimHoldMs`, a `mirage.snap_aim` signal is emitted once per canary.
   */
  onAim(sessionId: SessionId, aim: AimInput): MirageSignal | null {
    if (this.disposed) return null;
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.decoys.length === 0) return null;

    const at = aim.at ?? ms(this.now());
    const direction = normalize(aim.direction);
    let result: MirageSignal | null = null;

    for (const decoy of state.decoys) {
      const inside = pointWithinCone(aim.origin, direction, decoyCenter(decoy), this.config.aimConeDeg);
      if (!inside) {
        state.aimSince.delete(decoy.id);
        continue;
      }

      const since = state.aimSince.get(decoy.id) ?? at;
      state.aimSince.set(decoy.id, since);
      if (result === null && at - since >= this.config.aimHoldMs) {
        state.aimSince.delete(decoy.id);
        result = this.signal(sessionId, at, {
          code: "mirage.snap_aim",
          weight: this.config.snapAimWeight,
          confidence: 1,
          message: "Crosshair held on an invisible decoy",
          decoyId: decoy.id,
          detail: {
            heldMs: Math.round(at - since),
            coneDeg: this.config.aimConeDeg,
            kind: decoy.kind,
          },
        });
      }
    }

    return result;
  }

  /**
   * Feed a validated movement segment. Repeatedly skirting an invisible obstacle
   * (without colliding with it) is weak "map knowledge" evidence.
   */
  onMove(sessionId: SessionId, move: MoveInput): MirageSignal | null {
    if (this.disposed) return null;
    const state = this.sessions.get(sessionId);
    if (state === undefined || state.decoys.length === 0) return null;
    if (distance(move.from, move.to) < 0.5) return null;

    const at = move.at ?? ms(this.now());
    let result: MirageSignal | null = null;

    for (const decoy of state.decoys) {
      if (decoy.kind !== "obstacle" || decoy.volume.kind !== "aabb") continue;
      const gap = segmentDistanceToAabb(move.from, move.to, decoy.volume.box);
      const skirts = gap > 0.001 && gap <= SKIRT_MARGIN;

      if (!skirts) {
        state.skirts.delete(decoy.id);
        continue;
      }

      const count = (state.skirts.get(decoy.id) ?? 0) + 1;
      state.skirts.set(decoy.id, count);
      if (result === null && count >= this.config.avoidSkirts) {
        state.skirts.delete(decoy.id);
        result = this.signal(sessionId, at, {
          code: "mirage.avoid",
          weight: this.config.avoidWeight,
          confidence: Math.min(1, count / (this.config.avoidSkirts * 2)),
          message: "Player repeatedly moved around an invisible obstacle",
          decoyId: decoy.id,
          detail: { skirtingSamples: count, clearance: round2(gap) },
        });
      }
    }

    return result;
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  /** Subscribe to mirage events. */
  on(sink: MirageEventSink): () => void {
    this.listeners.add(sink);
    return () => {
      this.listeners.delete(sink);
    };
  }

  /** Buffered events (bounded to 256), oldest first. */
  recent(limit = this.recentEvents.length): readonly MirageEvent[] {
    return this.recentEvents.slice(Math.max(0, this.recentEvents.length - limit));
  }

  /** Remove and return buffered events. */
  drain(): MirageEvent[] {
    return this.recentEvents.splice(0);
  }

  /** Forget everything and release listeners. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.sessions.clear();
    this.listeners.clear();
    this.recentEvents.length = 0;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private stateFor(sessionId: SessionId): SessionState {
    let state = this.sessions.get(sessionId);
    if (state === undefined) {
      const player = this.playerFor?.(sessionId) ?? "";
      const seed = (hashString(`${sessionId}:${player}`) ^ 0x9e3779b9) >>> 0;
      state = {
        seed,
        rng: mulberry32(seed),
        decoys: [],
        spawnCount: 0,
        lastSpawnAt: Number.NEGATIVE_INFINITY,
        lastTickAt: ms(this.now()),
        aimSince: new Map(),
        skirts: new Map(),
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  private expire(state: SessionState, at: number): void {
    if (state.decoys.length === 0) return;
    const live = state.decoys.filter((decoy) => decoy.expiresAt > at);
    if (live.length === state.decoys.length) return;

    const liveIds = new Set(live.map((decoy) => decoy.id));
    for (const id of state.aimSince.keys()) if (!liveIds.has(id)) state.aimSince.delete(id);
    for (const id of state.skirts.keys()) if (!liveIds.has(id)) state.skirts.delete(id);
    state.decoys = live;
  }

  /** Build, publish, and forward one signal. */
  private signal(
    sessionId: SessionId,
    at: number,
    input: {
      readonly code: MirageSignalCode;
      readonly weight: number;
      readonly confidence: number;
      readonly message: string;
      readonly decoyId: string;
      readonly detail: MirageEvent["detail"];
    },
  ): MirageSignal {
    const signal: MirageSignal = {
      code: input.code,
      weight: input.weight,
      confidence: round2(input.confidence),
      message: input.message,
      decoyId: input.decoyId,
      detail: input.detail,
    };

    this.emit({
      type: "mirage.signal",
      at: ms(at),
      sessionId,
      code: input.code,
      message: input.message,
      severity: input.weight >= 30 ? "critical" : input.weight >= 10 ? "warn" : "notice",
      source: "server",
      advisory: true,
      decoyId: input.decoyId,
      signal,
      detail: input.detail,
    });

    this.forward(sessionId, signal, at);
    return signal;
  }

  /** Report evidence to the core engine (server-sourced when supported). */
  private forward(sessionId: SessionId, signal: MirageSignal, at: number): void {
    if (!this.config.forwardToEngine) return;
    const engine = this.engine;
    if (engine === null) return;

    const detail = { ...signal.detail, decoyId: signal.decoyId, confidence: signal.confidence };
    try {
      if (engine.reportServerEvidence !== undefined) {
        engine.reportServerEvidence(
          sessionId,
          {
            code: signal.code,
            weight: signal.weight,
            severity: signal.weight >= 30 ? "warn" : "notice",
            detail,
            message: signal.message,
          },
          at,
        );
        return;
      }
      engine.recordSignal?.(
        sessionId,
        { code: signal.code, weight: signal.weight, severity: "notice", detail },
        at,
      );
    } catch {
      // Host evidence sinks must never break shot resolution.
    }
  }

  private emit(event: MirageEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > 256) this.recentEvents.shift();
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Diagnostics must not affect gameplay.
      }
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error("strictly-mirage: monitor has been disposed");
  }
}

const EMPTY: readonly Decoy[] = Object.freeze([]);
const EMPTY_POSITIONS: readonly Vec3[] = Object.freeze([]);
const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Re-exported for host code that builds rays from view angles. */
export type { Ray, Vec3 };
