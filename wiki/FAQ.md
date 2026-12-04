# FAQ

### Is this a complete anti-cheat?

No. It is a server-authoritative validation toolkit plus client telemetry. It does
not include kernel drivers, memory scanning, binary attestation, or ML detection.
It stops the common multiplayer cheats: speed hacks, replays, floods, teleports,
and impossible state transitions.

### Why is `strictly` scoped as `@martinsuii/strictly`?

The unscoped `strictly` name is taken on npm by an unrelated package. All three
packages publish under the `@martinsuii` scope with `access: "public"`.

### Why zero runtime dependencies?

Every dependency in a server-side security component is attack surface and supply
chain risk. Core uses only `node:crypto` (`randomUUID`); the WS HMAC path uses
`node:crypto` too. Schema validation, token buckets, replay windows and DOM shims
are small enough to own.

### Why is `ws` an optional peer dependency?

The guard talks to a `WsLike` interface. `ws` is only needed for the
`@martinsuii/strictly-ws/ws` binding, tests and the demo. uWebSockets, Bun or a
custom transport implement the interface directly.

### Should I HMAC-sign client frames?

Yes, as **deterrence and attribution** — not as authentication. The key ships in
the client bundle, so a determined attacker can extract it. Signatures raise the
cost of naive tampering and make server-side correlation easier. Never trust a
signature as proof that the client is unmodified.

### Can client telemetry trigger a ban?

No. `engine.recordSignal()` clamps client contributions below the `kick`
threshold. `FrictionController` has no ban tier. Banning must be a server-side,
human-reviewable decision.

### Why do I see `clock_freeze` in normal play?

Some clients batch multiple frames under one timestamp. Configure
`clock.freezeSamples` higher, or treat freeze as `notice` unless physics/rate
events agree.

### Why does a legitimate client get `physics.speed`?

Usually a mismatched `dtMs` or a simulation that allows higher instantaneous speed
(e.g. dashes). Pass server tick deltas instead of client ones, raise
`speedTolerance`, or exempt dash windows via a state rule.

### Why is the score not hitting my `kick` threshold?

Check the decay half-life (`suspicion.decayHalfLifeMs`). A 30 s half-life means
score halves every 30 s; slow repeat offenders may hover below the threshold.
Lower the half-life or raise weights — but tune against real traffic first.

### How do I test without waiting on timers?

Every guard accepts an injected `now`. `HeartbeatMonitor`, `WsGuard.tick()` and
`FrictionController.tick()` let tests drive time deterministically. The repo's 219
tests do exactly that.

### Does it work with browsers that lack Web Crypto?

Yes. `createHmacSigner` returns a signer whose `sign()` rejects when
`crypto.subtle` is missing; `TelemetryClient` then sends the batch unsigned and
the server treats it as unauthenticated telemetry. Everything other than signing
works without Web Crypto.

### Does it support multiple transports per process?

Yes. One `StrictlyEngine` per process/worker, one `WsGuard` per connection, one
`UpgradeGate` per server. Sessions are not shared across processes — partition by
session id at your load balancer.

### How do I rotate HMAC keys?

Add the new key to `auth.keys`, sign new frames with the new `kid`, keep the old
key verifying during the overlap window, then remove it. Verification picks the
key by `kid`; `currentKid` only affects `authenticator.sign()`.

### Can I use only the rate limiter?

Yes: `import { TokenBucket, RateGuard } from "@martinsuii/strictly/rate"`. Every
guard is independently usable via a subpath export.

### What happens if an event sink throws?

It is isolated: the error is reported through `onListenerError` (as a
`listener_error` event) and validation continues. One bad sink cannot drop frames
for everyone.

### Where do I report bugs?

https://github.com/martinsuii/strictly/issues
