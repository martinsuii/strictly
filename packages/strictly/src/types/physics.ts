/**
 * Physics primitives shared by the engine and host applications.
 *
 * @packageDocumentation
 */

/** A world-space position. Hosts may map their own vector type onto this. */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Classification of a physics plausibility failure. */
export type PhysicsFindingKind = "dt" | "speed" | "acceleration" | "teleport" | "prediction";

/** One physics finding, mapped to an event by the engine. */
export interface PhysicsFinding {
  readonly kind: PhysicsFindingKind;
  /** Stable sub-code, e.g. `"physics.speed"`. */
  readonly code: string;
  /** Observed value (speed, distance, error, dt). */
  readonly observed: number;
  /** Configured limit that was exceeded. */
  readonly limit: number;
  /** Server-observed elapsed time for this transition. */
  readonly dtMs: number;
  /** Human-readable explanation. */
  readonly message: string;
}
