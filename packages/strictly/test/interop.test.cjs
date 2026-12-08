/**
 * Cross-package interop check (CJS): requires the CommonJS builds of all three
 * packages to confirm the `require` conditions resolve.
 */
const test = require("node:test");
const assert = require("node:assert/strict");

const { StrictlyEngine, ClockGuard } = require("@martinsuii/strictly");
const { FrameGuard, s } = require("@martinsuii/strictly-ws");
const { TelemetryClient, FrictionController } = require("@martinsuii/strictly-client");
const { OverwatchMonitor } = require("@martinsuii/strictly-overwatch");
const { MirageMonitor } = require("@martinsuii/strictly-mirage");

test("CJS: all packages require successfully", () => {
  assert.equal(typeof StrictlyEngine, "function");
  assert.equal(typeof ClockGuard, "function");
  assert.equal(typeof FrameGuard, "function");
  assert.equal(typeof TelemetryClient, "function");
  assert.equal(typeof FrictionController, "function");
  assert.equal(typeof OverwatchMonitor, "function");
  assert.equal(typeof MirageMonitor, "function");
});

test("CJS: engine and frame guard work", () => {
  const engine = new StrictlyEngine({ now: () => 0 });
  const id = engine.createSession();
  assert.equal(engine.ingest(id, { type: "move", seq: 1 }).accepted, true);
  engine.dispose();

  const guard = new FrameGuard({ schema: s.object({ a: s.number() }) });
  assert.equal(guard.parse('{"a":1}').ok, true);
  assert.equal(guard.parse('{"a":"x"}').ok, false);
});

test("CJS: subpath exports resolve", () => {
  const { SessionStore } = require("@martinsuii/strictly/sessions");
  assert.equal(typeof SessionStore, "function");
});
