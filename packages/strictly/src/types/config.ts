/**
 * Configuration types for the `strictly` server engine, plus the resolved
 * default configuration used when hosts do not override anything.
 *
 * Every value is a plain number/record so configs can be serialised, diffed, and
 * hot-swapped. `strictly` never reads environment variables or files: the host
 * owns configuration loading.
 *
 * @packageDocumentation
 */

import type { ViolationCode } from "./events.js";

/**
 * Clock and speed-hack tolerances.
 *
 * The server clock is the source of truth. Client timestamps are only used to
 * estimate a *ratio* of elapsed time, never an absolute time.
 */
export interface ClockConfig {
  /**
   * Offset (client clock − server clock, RTT-corrected) tolerated before a
   * `clock_skew` event is raised. Small offsets are normal (device clock drift).
   * @default 2000
   */
  readonly maxSkewMs: number;
  /**
   * Relative speed tolerance, e.g. `0.1` accepts client clocks running between
   * 0.9× and 1.1× of real time before the sample is out of band.
   * @default 0.12
   */
  readonly speedTolerance: number;
  /**
   * Minimum tolerance floor derived from jitter, in milliseconds. Prevents a
   * near-zero jitter estimate from making the detector hypersensitive.
   * @default 15
   */
  readonly jitterSigmaFloorMs: number;
  /**
   * Multiplier `k` applied to the measured jitter when widening the tolerance
   * (`tolerance = max(speedTolerance, k × jitterRatio)`).
   * @default 3
   */
  readonly jitterSigmaMultiplier: number;
  /**
   * EWMA smoothing factor for the reported ratio/offset, in `(0, 1]`.
   * @default 0.2
   */
  readonly ewmaAlpha: number;
  /**
   * Size of the sliding window used to estimate jitter. Window statistics are
   * maintained incrementally, so per-sample cost stays O(1).
   * @default 32
   */
  readonly windowSize: number;
  /**
   * Consecutive out-of-band samples required before `clock_speed_anomaly` is
   * raised. Suppresses verdicts caused by one-off GC pauses.
   * @default 4
   */
  readonly minSpeedSamples: number;
  /**
   * Consecutive zero-delta samples required before `clock_freeze` is raised.
   * @default 5
   */
  readonly freezeSamples: number;
}

/** Sequence/replay protection. */
export interface SequenceConfig {
  /**
   * Width of the per-stream replay window, in bits. Values outside `1..64` are
   * clamped. Larger windows tolerate more out-of-order delivery.
   * @default 64
   */
  readonly replayWindowBits: number;
  /**
   * How long a seen nonce is remembered. Must comfortably exceed the maximum
   * plausible frame flight time.
   * @default 120_000
   */
  readonly nonceTtlMs: number;
  /**
   * Hard cap on remembered nonces per session. Oldest entries are evicted
   * first (insertion order), keeping memory predictable under attack.
   * @default 2048
   */
  readonly nonceCacheSize: number;
  /**
   * When `true`, any sequence value not strictly greater than the watermark is
   * rejected, disabling the out-of-order replay window.
   * @default false
   */
  readonly strictMonotonic: boolean;
}

/** Token-bucket definition used by the rate guard. */
export interface BucketConfig {
  /** Maximum number of tokens (i.e. largest instantaneous burst). */
  readonly capacity: number;
  /** Tokens added per second (sustained rate). */
  readonly refillPerSecond: number;
}

/** Per-action-class rate limiting plus an optional byte budget. */
export interface RateConfig {
  /**
   * Buckets keyed by envelope `type` (e.g. `"move"`, `"chat"`). An unknown or
   * missing type falls back to {@link defaultBucket}.
   */
  readonly buckets: Readonly<Record<string, BucketConfig>>;
  /** Fallback bucket for action classes without an explicit entry. */
  readonly defaultBucket: BucketConfig;
  /**
   * Optional bucket charged by `envelope.bytes` in addition to the action
   * bucket, bounding inbound bandwidth independent of message count.
   */
  readonly byteBucket?: BucketConfig;
}

/** Authoritative movement/physics plausibility limits. */
export interface PhysicsConfig {
  /** Maximum plausible speed in world units per second. @default 12 */
  readonly maxSpeed: number;
  /** Maximum plausible acceleration in units per second². @default 90 */
  readonly maxAcceleration: number;
  /**
   * Multiplier applied to speed/acceleration limits to absorb legitimate
   * simulation differences (`1.15` = 15% grace).
   * @default 1.15
   */
  readonly speedTolerance: number;
  /**
   * Single-step distance beyond which a move is classified as a teleport
   * rather than a speed violation.
   * @default 60
   */
  readonly maxSnapDistance: number;
  /**
   * Maximum tolerated distance between the client's reported state and the
   * server's reconciliation prediction.
   * @default 2.5
   */
  readonly maxPredictionError: number;
  /** Smallest plausible client tick interval. @default 1 */
  readonly minDtMs: number;
  /** Largest plausible client tick interval before dt is flagged. @default 1000 */
  readonly maxDtMs: number;
}

/** Decaying suspicion scoring and verdict thresholds. */
export interface SuspicionConfig {
  /**
   * Weight added per violation code. Unknown codes use {@link fallbackWeight}.
   */
  readonly weights: Readonly<Partial<Record<ViolationCode, number>>>;
  /** Weight used for a violation code missing from {@link weights}. @default 1 */
  readonly fallbackWeight: number;
  /**
   * Half-life of the suspicion score in milliseconds. The score decays
   * exponentially: `score × 0.5^(Δt / halfLife)`.
   * @default 30_000
   */
  readonly decayHalfLifeMs: number;
  /** Score ceiling. @default 100 */
  readonly maxScore: number;
  /**
   * Ascending score thresholds. The verdict is the highest tier whose
   * threshold is met.
   * @default { warn: 5, throttle: 20, review: 50, kick: 85 }
   */
  readonly thresholds: Readonly<Record<"warn" | "throttle" | "review" | "kick", number>>;
  /**
   * Hysteresis band: an existing verdict only de-escalates once the score
   * falls below `threshold - hysteresis`. Prevents flapping.
   * @default 3
   */
  readonly hysteresis: number;
  /** Maximum evidence entries retained per session for `explain()`. @default 32 */
  readonly evidenceLimit: number;
}

/** Session store capacity and cleanup behaviour. */
export interface SessionStoreConfig {
  /** Maximum live sessions. The least-recently-used session is evicted. @default 10_000 */
  readonly maxSessions: number;
  /** Idle time after which a session is eligible for eviction. @default 300_000 */
  readonly idleTtlMs: number;
  /**
   * Maximum number of sessions inspected per `sweep()` call, so cleanup never
   * blocks the event loop for long.
   * @default 256
   */
  readonly sweepBudget: number;
  /**
   * Optional eager sweep interval. Omit to rely on lazy sweeps triggered by
   * `ingest()`. Any timer created is `unref()`'d.
   */
  readonly sweepIntervalMs?: number;
}

/** Fully resolved engine configuration. */
export interface StrictlyConfig {
  readonly clock: ClockConfig;
  readonly sequence: SequenceConfig;
  readonly rate: RateConfig;
  readonly physics: PhysicsConfig;
  readonly suspicion: SuspicionConfig;
  readonly sessions: SessionStoreConfig;
}

/** Deep-partial config accepted by {@link StrictlyEngine} options. */
export interface StrictlyConfigInput {
  readonly clock?: Partial<ClockConfig>;
  readonly sequence?: Partial<SequenceConfig>;
  readonly rate?: Partial<RateConfig>;
  readonly physics?: Partial<PhysicsConfig>;
  readonly suspicion?: Partial<SuspicionConfig>;
  readonly sessions?: Partial<SessionStoreConfig>;
}

/**
 * Default configuration.
 *
 * Tuned for a 20–30 Hz authoritative game loop: generous enough that normal
 * network jitter does not produce verdicts, strict enough to catch the common
 * speed-hack / replay / rate-flood cheats.
 */
export const defaultConfig: StrictlyConfig = Object.freeze({
  clock: Object.freeze({
    maxSkewMs: 2000,
    speedTolerance: 0.12,
    jitterSigmaFloorMs: 15,
    jitterSigmaMultiplier: 3,
    ewmaAlpha: 0.2,
    windowSize: 32,
    minSpeedSamples: 4,
    freezeSamples: 5,
  }),
  sequence: Object.freeze({
    replayWindowBits: 64,
    nonceTtlMs: 120_000,
    nonceCacheSize: 2048,
    strictMonotonic: false,
  }),
  rate: Object.freeze({
    buckets: Object.freeze({
      move: Object.freeze({ capacity: 40, refillPerSecond: 40 }),
      action: Object.freeze({ capacity: 12, refillPerSecond: 6 }),
      chat: Object.freeze({ capacity: 5, refillPerSecond: 1 }),
    }),
    defaultBucket: Object.freeze({ capacity: 20, refillPerSecond: 10 }),
    byteBucket: Object.freeze({ capacity: 64 * 1024, refillPerSecond: 64 * 1024 }),
  }),
  physics: Object.freeze({
    maxSpeed: 12,
    maxAcceleration: 90,
    speedTolerance: 1.15,
    maxSnapDistance: 60,
    maxPredictionError: 2.5,
    minDtMs: 1,
    maxDtMs: 1000,
  }),
  suspicion: Object.freeze({
    weights: Object.freeze({
      rate_exceeded: 6,
      sequence_replay: 10,
      sequence_out_of_window: 4,
      nonce_reused: 10,
      clock_skew: 3,
      clock_speed_anomaly: 12,
      clock_freeze: 8,
      clock_backwards: 8,
      input_jitter: 1,
      physics_violation: 8,
      state_violation: 6,
      server_evidence: 1,
      heartbeat_missed: 4,
    }),
    fallbackWeight: 1,
    decayHalfLifeMs: 30_000,
    maxScore: 100,
    thresholds: Object.freeze({ warn: 5, throttle: 20, review: 50, kick: 85 }),
    hysteresis: 3,
    evidenceLimit: 32,
  }),
  sessions: Object.freeze({
    maxSessions: 10_000,
    idleTtlMs: 300_000,
    sweepBudget: 256,
  }),
});

/** Clamp a numeric config value into an inclusive range. */
const clampNumber = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;

/**
 * Resolve a (possibly partial) configuration against {@link defaultConfig}.
 *
 * The result is deeply frozen. Invalid numbers (NaN/Infinity) and out-of-range
 * values are clamped; structural mistakes throw at construction time so hosts
 * fail fast during boot rather than during gameplay.
 *
 * @param input - Partial overrides, typically from the host's config file.
 * @returns A frozen, fully resolved {@link StrictlyConfig}.
 */
export const resolveConfig = (input: StrictlyConfigInput = {}): StrictlyConfig => {
  const clock = { ...defaultConfig.clock, ...input.clock };
  const sequence = {
    ...defaultConfig.sequence,
    ...input.sequence,
    replayWindowBits: Math.round(clampNumber(sequenceBits(input), 1, 64)),
  };
  const rate = {
    ...defaultConfig.rate,
    ...input.rate,
    buckets: { ...defaultConfig.rate.buckets, ...input.rate?.buckets },
    defaultBucket: { ...defaultConfig.rate.defaultBucket, ...input.rate?.defaultBucket },
    ...(input.rate?.byteBucket !== undefined
      ? { byteBucket: { ...defaultConfig.rate.byteBucket, ...input.rate.byteBucket } }
      : {}),
  };
  const physics = { ...defaultConfig.physics, ...input.physics };
  const suspicion = {
    ...defaultConfig.suspicion,
    ...input.suspicion,
    weights: { ...defaultConfig.suspicion.weights, ...input.suspicion?.weights },
    thresholds: { ...defaultConfig.suspicion.thresholds, ...input.suspicion?.thresholds },
  };
  const sessions = { ...defaultConfig.sessions, ...input.sessions };

  const resolved: StrictlyConfig = {
    clock: Object.freeze({
      ...clock,
      maxSkewMs: Math.max(0, clock.maxSkewMs),
      speedTolerance: clampNumber(clock.speedTolerance, 0, 1),
      jitterSigmaFloorMs: Math.max(0, clock.jitterSigmaFloorMs),
      jitterSigmaMultiplier: Math.max(0, clock.jitterSigmaMultiplier),
      ewmaAlpha: clampNumber(clock.ewmaAlpha, 0.001, 1),
      windowSize: Math.round(clampNumber(clock.windowSize, 4, 512)),
      minSpeedSamples: Math.round(clampNumber(clock.minSpeedSamples, 1, 64)),
      freezeSamples: Math.round(clampNumber(clock.freezeSamples, 1, 64)),
    }),
    sequence: Object.freeze({
      ...sequence,
      nonceTtlMs: Math.max(1, sequence.nonceTtlMs),
      nonceCacheSize: Math.round(clampNumber(sequence.nonceCacheSize, 16, 1_000_000)),
    }),
    rate: Object.freeze({
      buckets: Object.freeze(mapBuckets(rate.buckets)),
      defaultBucket: freezeBucket(rate.defaultBucket),
      ...(rate.byteBucket !== undefined ? { byteBucket: freezeBucket(rate.byteBucket) } : {}),
    }),
    physics: Object.freeze({
      ...physics,
      maxSpeed: Math.max(0, physics.maxSpeed),
      maxAcceleration: Math.max(0, physics.maxAcceleration),
      speedTolerance: clampNumber(physics.speedTolerance, 1, 100),
      maxSnapDistance: Math.max(0, physics.maxSnapDistance),
      maxPredictionError: Math.max(0, physics.maxPredictionError),
      minDtMs: Math.max(0, physics.minDtMs),
      maxDtMs: Math.max(physics.minDtMs, physics.maxDtMs),
    }),
    suspicion: Object.freeze({
      ...suspicion,
      weights: Object.freeze({ ...suspicion.weights }),
      fallbackWeight: Math.max(0, suspicion.fallbackWeight),
      decayHalfLifeMs: Math.max(1, suspicion.decayHalfLifeMs),
      maxScore: Math.max(1, suspicion.maxScore),
      thresholds: Object.freeze({
        warn: Math.max(0, suspicion.thresholds.warn),
        throttle: Math.max(0, suspicion.thresholds.throttle),
        review: Math.max(0, suspicion.thresholds.review),
        kick: Math.max(0, suspicion.thresholds.kick),
      }),
      hysteresis: Math.max(0, suspicion.hysteresis),
      evidenceLimit: Math.round(clampNumber(suspicion.evidenceLimit, 1, 1024)),
    }),
    sessions: Object.freeze({
      ...sessions,
      maxSessions: Math.round(clampNumber(sessions.maxSessions, 1, 10_000_000)),
      idleTtlMs: Math.max(1, sessions.idleTtlMs),
      sweepBudget: Math.round(clampNumber(sessions.sweepBudget, 1, 100_000)),
      ...(sessions.sweepIntervalMs !== undefined
        ? { sweepIntervalMs: Math.max(10, sessions.sweepIntervalMs) }
        : {}),
    }),
  };

  return resolved;
};

/** Read the requested replay window width from either partial/default source. */
const sequenceBits = (input: StrictlyConfigInput): number =>
  input.sequence?.replayWindowBits ?? defaultConfig.sequence.replayWindowBits;

/** Freeze a single bucket, clamping negatives to zero. */
const freezeBucket = (bucket: BucketConfig): BucketConfig =>
  Object.freeze({
    capacity: Math.max(0, bucket.capacity),
    refillPerSecond: Math.max(0, bucket.refillPerSecond),
  });

/** Freeze every bucket in a record. */
const mapBuckets = (
  buckets: Readonly<Record<string, BucketConfig>>,
): Record<string, BucketConfig> => {
  const out: Record<string, BucketConfig> = {};
  for (const key of Object.keys(buckets)) {
    const bucket = buckets[key];
    if (bucket !== undefined) out[key] = freezeBucket(bucket);
  }
  return out;
};
