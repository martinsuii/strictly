import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EventBus, asSessionId, ms } from "../dist/esm/index.js";
import type { StrictlyEvent } from "../dist/esm/index.js";

const event = (id: number, type: StrictlyEvent["type"] = "rate_exceeded"): StrictlyEvent =>
  ({
    id: String(id),
    type,
    severity: "warn",
    source: "server",
    sessionId: asSessionId("s"),
    at: ms(id),
    code: `code.${id}`,
    message: `event ${id}`,
    detail: { action: "move", capacity: 1, refillPerSecond: 1, available: 0, requested: 1, retryAfterMs: 1 },
    weight: 0,
    suspicionAfter: 0,
  }) as StrictlyEvent;

describe("EventBus", () => {
  it("delivers events to every subscriber in order", () => {
    const bus = new EventBus();
    const a: string[] = [];
    const b: string[] = [];
    bus.subscribe((item) => a.push(item.id));
    bus.subscribe((item) => b.push(item.id));
    bus.emit(event(1));
    bus.emit(event(2));
    assert.deepEqual(a, ["1", "2"]);
    assert.deepEqual(b, ["1", "2"]);
    assert.equal(bus.emitted, 2);
  });

  it("stops delivering after unsubscribe", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const unsubscribe = bus.subscribe((item) => seen.push(item.id));
    bus.emit(event(1));
    unsubscribe();
    unsubscribe();
    bus.emit(event(2));
    assert.deepEqual(seen, ["1"]);
  });

  it("contains throwing subscribers and reports them", () => {
    const errors: string[] = [];
    const bus = new EventBus({
      onListenerError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
    });
    const seen: string[] = [];
    bus.subscribe(() => {
      throw new Error("bad sink");
    });
    bus.subscribe((item) => seen.push(item.id));

    assert.doesNotThrow(() => bus.emit(event(1)));
    assert.deepEqual(seen, ["1"], "later subscribers still run");
    assert.deepEqual(errors, ["bad sink"]);
  });

  it("drops oldest events on overflow by default", () => {
    const bus = new EventBus({ capacity: 3 });
    for (let i = 1; i <= 5; i += 1) bus.emit(event(i));
    assert.equal(bus.size, 3);
    assert.equal(bus.dropped, 2);
    assert.deepEqual(
      bus.recent().map((item) => item.id),
      ["3", "4", "5"],
    );
  });

  it("drops newest events when configured", () => {
    const bus = new EventBus({ capacity: 2, overflow: "drop-new" });
    for (let i = 1; i <= 4; i += 1) bus.emit(event(i));
    assert.deepEqual(
      bus.recent().map((item) => item.id),
      ["1", "2"],
    );
    assert.equal(bus.dropped, 2);
  });

  it("limits recent() to the newest n events", () => {
    const bus = new EventBus({ capacity: 10 });
    for (let i = 1; i <= 6; i += 1) bus.emit(event(i));
    assert.deepEqual(
      bus.recent(2).map((item) => item.id),
      ["5", "6"],
    );
  });

  it("drains buffered events exactly once", () => {
    const bus = new EventBus();
    bus.emit(event(1));
    bus.emit(event(2));
    assert.equal(bus.drain().length, 2);
    assert.equal(bus.drain().length, 0);
    assert.equal(bus.size, 0);
  });

  it("clears buffer and counters, and dispose removes subscribers", () => {
    const bus = new EventBus({ capacity: 1 });
    const seen: string[] = [];
    bus.subscribe((item) => seen.push(item.id));
    bus.emit(event(1));
    bus.emit(event(2));
    bus.clear();
    assert.equal(bus.size, 0);
    assert.equal(bus.dropped, 0);
    bus.dispose();
    bus.emit(event(3));
    assert.deepEqual(seen, ["1", "2"]);
  });
});
