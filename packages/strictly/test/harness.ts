/**
 * Shared test helpers.
 *
 * Tests import the *built* ESM output (`dist/esm`) rather than `src`, so the
 * suite exercises exactly what consumers get, including the dual-package
 * boundary. Run `npm test` (which builds first) rather than invoking `node
 * --test` directly on a clean checkout.
 */

import { StrictlyEngine } from "../dist/esm/index.js";
import type {
  StrictlyEngineOptions,
  StrictlyEvent,
  SessionId,
} from "../dist/esm/index.js";

/** Minimal authoritative state used across engine tests. */
export interface TestState {
  x: number;
  y: number;
  z: number;
}

/** Deterministic, manually advanced clock. */
export class FakeClock {
  private current = 0;

  /** Bound callback suitable for `now` options. */
  readonly now = (): number => this.current;

  /** Current fake time in milliseconds. */
  get value(): number {
    return this.current;
  }

  /** Advance by `delta` milliseconds (must be non-negative). */
  advance(delta: number): this {
    if (!Number.isFinite(delta) || delta < 0) {
      throw new Error(`FakeClock.advance: invalid delta ${delta}`);
    }
    this.current += delta;
    return this;
  }

  /** Jump to an absolute time. */
  set(value: number): this {
    this.current = value;
    return this;
  }
}

/** Seeded LCG so "random" jitter tests are reproducible. */
export class SeededRandom {
  private state: number;

  constructor(seed = 0x2f6e2b1) {
    this.state = seed >>> 0;
  }

  /** Uniform float in `[0, 1)`. */
  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 0x1_0000_0000;
  }

  /** Uniform float in `[-spread, spread]`. */
  symmetric(spread: number): number {
    return (this.next() * 2 - 1) * spread;
  }
}

/** Build an engine with a fake clock and an optional event collector. */
export const createTestEngine = (
  options: Partial<StrictlyEngineOptions<TestState>> = {},
): {
  engine: StrictlyEngine<TestState>;
  clock: FakeClock;
  events: StrictlyEvent[];
  sessionId: SessionId;
} => {
  const clock = new FakeClock();
  const events: StrictlyEvent[] = [];
  const engine = new StrictlyEngine<TestState>({
    now: clock.now,
    physics: { positionOf: (state) => state },
    ...options,
  });
  engine.on((event) => {
    events.push(event);
  });
  const sessionId = engine.createSession();
  return { engine, clock, events, sessionId };
};

/** Count events of a given type in a collected list. */
export const countType = (events: readonly StrictlyEvent[], type: string): number =>
  events.filter((event) => event.type === type).length;

/** Deterministic list of event types, useful for assertions on ordering. */
export const types = (events: readonly StrictlyEvent[]): string[] =>
  events.map((event) => event.type);
