# Performance

`strictly` is designed for per-frame work on a server that already runs a game
loop: bounded memory, O(1) per-message state on the hot path, no `await`, no
timers, and no unbounded queues.

## Measured throughput

Run `npm run bench` (Node 22+, `--expose-gc`) for numbers on your hardware. The
benchmark reports ops/sec plus p50/p99 per-operation latency for:

- `StrictlyEngine.ingest` with a stateful move envelope (rate + physics + clock),
- `FrameGuard.parse` over a ~250-byte signed JSON frame.

Indicative results on a modern x86 laptop (single core, Node 26, 200k
iterations):

| Path | Throughput | p50 | p99 |
| --- | --- | --- | --- |
| `engine.ingest` (move + physics + clock) | ~161 k ops/s | 3.8 µs | 14.3 µs |
| `FrameGuard.parse` (schema) | ~256 k ops/s | 2.4 µs | 4.7 µs |
| `FrameGuard.parse` + HMAC verify | ~108 k ops/s | 6.7 µs | 18.1 µs |

Max latencies in the table above are dominated by GC pauses (several
milliseconds on a single sample), which is why the p50/p99 columns matter more
than the mean. Numbers are indicative: always measure your own workload with
`npm run bench`.

HMAC verification dominates the transport path. At 60 Hz with 200 players, that
is ~12k verifications/second — roughly 5% of a single core. Cache the parsed
frame instead of re-parsing if the same envelope is inspected twice.

## Allocation notes

- **Pass path**: rules return a shared frozen `PASS`; schema validation writes
  failures into a stack object; `FrameGuard.parse` allocates only the parsed JSON.
- **Violations**: exactly one event object (+ one evidence entry) per detection,
  plus an escalation event when a tier changes. Violations are exceptional.
- **Clock statistics**: a fixed `Float64Array` ring with incremental `sum`/`sumSq`,
  so jitter/variance costs O(1) and zero allocation.
- **Sequence windows**: one `bigint` per stream, shifted in place.
- **Nonce cache**: a `Map` with insertion-order eviction; no per-claim allocation
  beyond the key itself.
- **Session store**: a single `Map`; `sweep()` inspects at most `sweepBudget`
  sessions and resumes across calls.

## Bounded resources

| Resource | Bound |
| --- | --- |
| Sessions | `sessions.maxSessions` (LRU eviction) |
| Nonces per session | `sequence.nonceCacheSize` |
| Evidence per session | `suspicion.evidenceLimit` |
| Event ring | 1024 (drop-oldest by default) |
| Outbound queue | `backpressure.maxQueue`, watermarks, hard close |
| Frame size/depth/keys | `frame.maxBytes` / `maxDepth` / `maxKeys` pre-parse |
| Client telemetry queue | `maxQueue` with drop counting |

## Things that are *not* on the hot path

- JSON schema compilation (once, at construction),
- key imports (HMAC keys are imported lazily once per signer),
- idle sweeps (budgeted; `unref()`'d interval is optional),
- heartbeat timers (`unref()`'d; `tick()` available for game-loop-driven setups),
- any logging or I/O — the engine emits events to an in-memory bus and never
  awaits a sink.

## Tuning guidance

- Keep `clock.windowSize` at 32; larger windows smooth more but react slower.
- Prefer `dtMs` from your server tick over arrival-time deltas for physics; the
  engine falls back to arrival time when omitted.
- Set `sequence.strictMonotonic` only if your transport guarantees ordering —
  otherwise you lose legitimate out-of-order tolerance.
- Size `rate.buckets.move.capacity` to your maximum input burst (e.g. one second
  of input at your tick rate), not to your average.

## Mirage canaries

Decoy cost is O(decoy count) per shot, aim sample and movement segment, with a
hard cap of `maxActive` (default 3) per session. Geometry allocates only for the
small vector helpers; placement runs at most once per `spawnIntervalMs`
(default 4 s). Nothing in `onShot`/`onAim`/`onMove` is O(world size).

Client-side, `filterHiddenEntities()` is a single linear pass over the entity
list. Run it once per frame and reuse the result for rendering, collision and
aim assist.
