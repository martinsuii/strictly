/**
 * Micro-benchmark: engine ingestion and frame validation.
 *
 * Run with `npm run bench` (add `--expose-gc` for cleaner numbers).
 * Reports ops/sec plus p50/p99 per-operation latency.
 */

import { hrNow, nowMs } from "./clock.ts";

import { StrictlyEngine } from "@martinsuii/strictly";
import { FrameGuard, s, signEnvelope } from "@martinsuii/strictly-ws";

interface BenchResult {
  readonly name: string;
  readonly iterations: number;
  readonly opsPerSecond: number;
  readonly p50Us: number;
  readonly p99Us: number;
  readonly maxUs: number;
}

/** Format a number with thousands separators. */
const fmt = (value: number): string => Math.round(value).toLocaleString("en-US");

/** Measure `iterations` calls of `fn`, recording per-call latency. */
const measure = (
  name: string,
  iterations: number,
  fn: (i: number) => void,
): BenchResult => {
  const samples = new Float64Array(iterations);
  const started = hrNow();
  for (let i = 0; i < iterations; i += 1) {
    const begin = hrNow();
    fn(i);
    samples[i] = hrNow() - begin;
  }
  const elapsedMs = hrNow() - started;
  const sorted = Array.from(samples).sort((a, b) => a - b);
  const pick = (quantile: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * quantile))] ?? 0;

  return {
    name,
    iterations,
    opsPerSecond: (iterations / elapsedMs) * 1_000,
    p50Us: pick(0.5) * 1_000,
    p99Us: pick(0.99) * 1_000,
    maxUs: (sorted[sorted.length - 1] ?? 0) * 1_000,
  };
};

const print = (result: BenchResult): void => {
  console.log(
    `${result.name.padEnd(42)} ${fmt(result.opsPerSecond).padStart(12)} ops/s  ` +
      `p50 ${result.p50Us.toFixed(2).padStart(7)} µs  ` +
      `p99 ${result.p99Us.toFixed(2).padStart(7)} µs  ` +
      `max ${result.maxUs.toFixed(1).padStart(8)} µs`,
  );
};

const ITERATIONS = Number(process.env["BENCH_ITERATIONS"] ?? 200_000);

// ---------------------------------------------------------------------------
// 1. Engine ingestion (stateful move: rate + clock + physics)
// ---------------------------------------------------------------------------

let engineNow = 1_000_000;
const engine = new StrictlyEngine<{ x: number; y: number; z: number }>({
  now: () => engineNow,
  physics: { positionOf: (state) => state },
});
const sessionId = engine.createSession();

const engineResult = measure("StrictlyEngine.ingest (move + physics)", ITERATIONS, (i) => {
  engineNow += 16;
  engine.ingest(sessionId, {
    type: "move",
    seq: i + 1,
    clientTs: engineNow,
    nonce: `n-${i}`,
    state: { x: (i % 100) * 0.01, y: 0, z: 0 },
  });
});
print(engineResult);

// ---------------------------------------------------------------------------
// 2. Frame parsing + schema validation
// ---------------------------------------------------------------------------

const schema = s.object({
  v: s.literal(1),
  type: s.literal("move"),
  seq: s.number({ integer: true, min: 0 }),
  ts: s.number(),
  nonce: s.string({ maxLength: 64 }),
  x: s.number({ min: -512, max: 512 }),
  y: s.number({ min: -512, max: 512 }),
});

const guard = new FrameGuard({ schema, maxBytes: 4096 });
const wire = JSON.stringify({
  v: 1,
  type: "move",
  seq: 1,
  ts: 1_700_000_000_000,
  nonce: "01234567-89ab-cdef-0123-456789abcdef",
  x: 12.5,
  y: -3.25,
});

const frameResult = measure("FrameGuard.parse (schema)", ITERATIONS, () => {
  const parsed = guard.parse(wire);
  if (!parsed.ok) throw new Error("bench frame unexpectedly rejected");
});
print(frameResult);

// ---------------------------------------------------------------------------
// 3. Frame parsing + HMAC verification
// ---------------------------------------------------------------------------

const { EnvelopeAuthenticator } = await import("@martinsuii/strictly-ws");
const secret = "bench-secret";
const authenticator = new EnvelopeAuthenticator({
  keys: { k1: secret },
  currentKid: "k1",
  maxClockSkewMs: 60_000,
  now: () => 1_700_000_000_000,
});
const signed = signEnvelope(
  { v: 1, type: "move", seq: 1, ts: 1_700_000_000_000, nonce: "n-1", x: 1, y: 2 },
  secret,
  "k1",
);

const authResult = measure("FrameGuard.parse + HMAC verify", Math.floor(ITERATIONS / 4), () => {
  const verified = authenticator.verify(signed);
  if (!verified.ok) throw new Error("bench signature unexpectedly rejected");
});
print(authResult);

console.log(
  `\nnode ${process.version} · ${nowMs().toFixed(0)} ms wall clock · ` +
    `${ITERATIONS.toLocaleString("en-US")} iterations (auth: ${Math.floor(ITERATIONS / 4).toLocaleString("en-US")})`,
);
