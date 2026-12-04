/**
 * Authoritative movement/physics plausibility checks.
 *
 * These checks are *advisory corroboration*: they run on server-observed
 * positions and timings, so a violation can safely contribute to a `kick`
 * verdict. The guard is intentionally model-agnostic — hosts pass in positions
 * extracted from their own state, and may supply a {@link PhysicsModel} so the
 * engine can also diff client state against server predictions.
 *
 * @packageDocumentation
 */

import type { PhysicsConfig } from "./types/config.js";
import type { PhysicsFinding } from "./types/physics.js";
import { distance3 } from "./types/primitives.js";
import type { Vec3 } from "./types/physics.js";

export type { PhysicsFinding, Vec3 } from "./types/physics.js";

/**
 * Validates successive positions in time.
 *
 * State is O(1) per session: last position, last speed, and a teleport streak
 * counter (so a legitimate respawn is not punished as hard as repeated jumps).
 */
export class PhysicsGuard {
  private readonly config: PhysicsConfig;
  private lastSpeed = 0;
  private teleportStreak = 0;

  constructor(config: PhysicsConfig) {
    this.config = config;
  }

  /**
   * Check a state transition.
   *
   * @param previous - Last accepted position, or `null` on first contact.
   * @param next - Proposed position.
   * @param dtMs - Server-observed elapsed time since the previous envelope.
   * @returns Findings; empty when the transition is plausible.
   */
  validate(previous: Vec3 | null, next: Vec3, dtMs: number): PhysicsFinding[] {
    const findings: PhysicsFinding[] = [];
    const tolerance = this.config.speedTolerance;
    const maxSpeed = this.config.maxSpeed * tolerance;

    if (!Number.isFinite(dtMs) || dtMs <= 0) {
      return findings;
    }

    if (dtMs < this.config.minDtMs || dtMs > this.config.maxDtMs) {
      findings.push({
        kind: "dt",
        code: "physics.dt",
        observed: dtMs,
        limit:
          dtMs < this.config.minDtMs ? this.config.minDtMs : this.config.maxDtMs,
        dtMs,
        message: "Client tick interval is outside the plausible range",
      });
    }

    if (previous === null) {
      this.lastSpeed = 0;
      return findings;
    }

    const distance = distance3(
      previous.x,
      previous.y,
      previous.z,
      next.x,
      next.y,
      next.z,
    );

    if (distance > this.config.maxSnapDistance) {
      this.teleportStreak += 1;
      findings.push({
        kind: "teleport",
        code: "physics.teleport",
        observed: distance,
        limit: this.config.maxSnapDistance,
        dtMs,
        message: "Single-step displacement exceeds the teleport threshold",
      });
    } else {
      this.teleportStreak = 0;
    }

    const dtSeconds = dtMs / 1000;
    const speed = distance / dtSeconds;
    if (speed > maxSpeed) {
      findings.push({
        kind: "speed",
        code: "physics.speed",
        observed: speed,
        limit: maxSpeed,
        dtMs,
        message: "Movement speed exceeds the configured maximum",
      });
    }

    const acceleration = Math.abs(speed - this.lastSpeed) / dtSeconds;
    const maxAcceleration = this.config.maxAcceleration * tolerance;
    if (acceleration > maxAcceleration) {
      findings.push({
        kind: "acceleration",
        code: "physics.acceleration",
        observed: acceleration,
        limit: maxAcceleration,
        dtMs,
        message: "Acceleration exceeds the configured maximum",
      });
    }

    this.lastSpeed = speed;
    return findings;
  }

  /**
   * Compare a client-reported position with the server's prediction.
   *
   * Large prediction error usually means desync or a hostile client, so it is
   * reported but weighted lower than a hard speed violation.
   */
  reconcile(observed: Vec3, predicted: Vec3, dtMs: number): PhysicsFinding | null {
    const error = distance3(
      observed.x,
      observed.y,
      observed.z,
      predicted.x,
      predicted.y,
      predicted.z,
    );
    if (error <= this.config.maxPredictionError) return null;
    return {
      kind: "prediction",
      code: "physics.prediction",
      observed: error,
      limit: this.config.maxPredictionError,
      dtMs,
      message: "Client state diverges from the server prediction",
    };
  }

  /** Number of consecutive teleport-classified steps. */
  get consecutiveTeleports(): number {
    return this.teleportStreak;
  }

  /** Reset derived state (e.g. after a legitimate respawn/teleport). */
  reset(): void {
    this.lastSpeed = 0;
    this.teleportStreak = 0;
  }
}
