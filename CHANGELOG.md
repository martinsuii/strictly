# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Monorepo scaffold (`packages/strictly`, `packages/strictly-ws`,
  `packages/strictly-client`) with dual ESM/CJS builds, strict TypeScript
  configuration, and zero runtime dependencies.
- `@martinsuii/strictly`: `StrictlyEngine` composing `ClockGuard`,
  `SequenceGuard`/`NonceCache`, `RateGuard`/`TokenBucket`, `PhysicsGuard`,
  `StateGuard` (+ five built-in rule factories), `SuspicionScorer`,
  `SessionStore`, and a bounded `EventBus`. Structured discriminated event
  union with typed per-event details and `source: "server" | "client"`.
  Untrusted client signals are clamped below the `kick` threshold.
- `@martinsuii/strictly-ws`: `UpgradeGate` (origins, header caps, per-IP connect
  rate, connection caps, subprotocols, auth hook), `FrameGuard` (pre-parse byte
  cap, UTF-8, depth/key scan, compiled strict schemas), HMAC-SHA256 envelope
  auth with key rotation and constant-time compare, heartbeat monitor with RTT
  EWMA, priority outbound backpressure, and `WsGuard` wiring it together.
  Adapter-first with an optional `ws` peer binding.
- `@martinsuii/strictly-client`: SSR-safe env shim, visibility/focus, input
  cadence, frame-stall and tamper signals, batched `TelemetryClient` with
  monotonic sequencing and optional Web Crypto HMAC signing, graduated
  `FrictionController` (no ban tier), and a `connect()` transport with
  heartbeats, canonical signing, and reconnect backoff.
- Runnable `examples/echo-game` (HTTP + WS + browser bundle) and
  `examples/headless-cheat.ts` end-to-end attacker scenarios.
- Documentation: threat model, API reference, performance notes, per-package
  READMEs.
- Benchmarks for ingestion, frame parsing, and HMAC verification.
- 219 unit/integration/interop tests (ESM + CJS).

### Notes

- Package names are scoped (`@martinsuii/*`) because the unscoped `strictly`
  name is already taken on npm.
- `ws` is an optional peer dependency, used only by the `/ws` binding, tests and
  the demo.
