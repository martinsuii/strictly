/**
 * Cross-package interop check (ESM): resolves the published `exports` maps of
 * all three packages and exercises a tiny round trip.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { StrictlyEngine, ClockGuard } from "@martinsuii/strictly";
import { FrameGuard, s, signEnvelope, EnvelopeAuthenticator } from "@martinsuii/strictly-ws";
import { TelemetryClient, FrictionController } from "@martinsuii/strictly-client";
import { OverwatchMonitor, resolveOverwatchConfig } from "@martinsuii/strictly-overwatch";
import { MirageMonitor, resolveMirageConfig } from "@martinsuii/strictly-mirage";

test("ESM: all packages resolve through their exports maps", async () => {
  assert.equal(typeof StrictlyEngine, "function");
  assert.equal(typeof ClockGuard, "function");
  assert.equal(typeof FrameGuard, "function");
  assert.equal(typeof TelemetryClient, "function");
  assert.equal(typeof FrictionController, "function");
  assert.equal(typeof signEnvelope, "function");
  assert.equal(typeof OverwatchMonitor, "function");
  assert.equal(typeof resolveOverwatchConfig, "function");
  assert.equal(typeof MirageMonitor, "function");
  assert.equal(typeof resolveMirageConfig, "function");
});

test("ESM: signed frame verifies end to end", () => {
  const secret = "interop-secret";
  const schema = s.object({
    v: s.literal(1),
    type: s.literal("move"),
    seq: s.number({ integer: true, min: 0 }),
    ts: s.number(),
    nonce: s.string(),
    kid: s.string(),
    sig: s.string(),
    x: s.number(),
  });
  const guard = new FrameGuard({ schema });
  const auth = new EnvelopeAuthenticator({
    keys: { k1: secret },
    now: () => 1_000,
  });

  const wire = JSON.stringify(
    signEnvelope({ v: 1, type: "move", seq: 1, ts: 1_000, nonce: "n", x: 1 }, secret, "k1"),
  );
  const parsed = guard.parse(wire);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(auth.verify(parsed.value).ok, true);
});

test("ESM: engine accepts a validated envelope", () => {
  const engine = new StrictlyEngine({ now: () => 1_000 });
  const id = engine.createSession();
  const result = engine.ingest(id, { type: "move", seq: 1 });
  assert.equal(result.accepted, true);
  engine.dispose();
});
