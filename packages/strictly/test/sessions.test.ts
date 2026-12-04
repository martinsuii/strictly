import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SessionStore, asSessionId } from "../dist/esm/index.js";
import type { SessionStoreConfig } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

interface Record {
  seen: number;
}

const config = (overrides: Partial<SessionStoreConfig> = {}): SessionStoreConfig => ({
  maxSessions: 100,
  idleTtlMs: 1_000,
  sweepBudget: 8,
  ...overrides,
});

const id = (value: string) => asSessionId(value);

const build = (
  storeConfig: SessionStoreConfig,
  clock: FakeClock,
): {
  store: SessionStore<Record>;
  evicted: { id: string; reason: string }[];
} => {
  const evicted: { id: string; reason: string }[] = [];
  const store = new SessionStore<Record>({
    config: storeConfig,
    now: clock.now,
    lastSeen: (record) => record.seen,
    onEvict: (sessionId, _record, reason) => {
      evicted.push({ id: sessionId, reason });
    },
  });
  return { store, evicted };
};

describe("SessionStore", () => {
  it("supports O(1) create, get, has and delete", () => {
    const clock = new FakeClock();
    const { store, evicted } = build(config(), clock);
    store.create(id("a"), { seen: 0 });
    assert.equal(store.size, 1);
    assert.equal(store.has(id("a")), true);
    assert.deepEqual(store.get(id("a")), { seen: 0 });
    assert.equal(store.delete(id("a")), true);
    assert.equal(store.delete(id("a")), false);
    assert.equal(store.size, 0);
    assert.deepEqual(evicted, [{ id: "a", reason: "closed" }]);
  });

  it("evicts the least-recently-used session at capacity", () => {
    const clock = new FakeClock();
    const { store, evicted } = build(config({ maxSessions: 2 }), clock);
    store.create(id("a"), { seen: 0 });
    store.create(id("b"), { seen: 0 });
    store.get(id("a")); // touch a, making b the oldest
    const created = store.create(id("c"), { seen: 0 });

    assert.equal(created.evicted, id("b"));
    assert.equal(store.has(id("a")), true);
    assert.equal(store.has(id("c")), true);
    assert.deepEqual(evicted, [{ id: "b", reason: "capacity" }]);
  });

  it("peek does not affect LRU order", () => {
    const clock = new FakeClock();
    const { store } = build(config({ maxSessions: 2 }), clock);
    store.create(id("a"), { seen: 0 });
    store.create(id("b"), { seen: 0 });
    store.peek(id("a"));
    assert.equal(store.create(id("c"), { seen: 0 }).evicted, id("a"));
  });

  it("sweeps idle sessions within the per-call budget and resumes", () => {
    const clock = new FakeClock();
    const { store, evicted } = build(config({ sweepBudget: 2, idleTtlMs: 100 }), clock);
    for (let i = 0; i < 6; i += 1) store.create(id(`s${i}`), { seen: 0 });

    clock.advance(500);
    const first = store.sweep(clock.value);
    assert.equal(first.length, 2, "budget must cap the first sweep");
    assert.equal(store.size, 4);

    const second = store.sweep(clock.value);
    assert.equal(second.length, 2);
    const third = store.sweep(clock.value);
    assert.equal(third.length, 2);
    assert.equal(store.size, 0);
    assert.equal(evicted.length, 6);
    assert.ok(evicted.every((item) => item.reason === "idle"));
  });

  it("does not evict active sessions", () => {
    const clock = new FakeClock();
    const { store } = build(config({ idleTtlMs: 100 }), clock);
    store.create(id("a"), { seen: 0 });
    clock.advance(50);
    assert.equal(store.sweep(clock.value).length, 0);
  });

  it("completes a full pass without an extra sweep", () => {
    const clock = new FakeClock();
    const { store } = build(config({ sweepBudget: 100, idleTtlMs: 100 }), clock);
    for (let i = 0; i < 5; i += 1) store.create(id(`s${i}`), { seen: 0 });
    clock.advance(500);
    assert.equal(store.sweep(clock.value).length, 5);
    assert.equal(store.sweep(clock.value).length, 0);
  });

  it("notifies every session on dispose and is idempotent", () => {
    const clock = new FakeClock();
    const { store, evicted } = build(config(), clock);
    store.create(id("a"), { seen: 0 });
    store.create(id("b"), { seen: 0 });
    store.dispose();
    store.dispose();
    assert.equal(store.size, 0);
    assert.equal(evicted.length, 2);
    assert.ok(evicted.every((item) => item.reason === "disposed"));
  });
});
