import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createId,
  isBrowser,
  monotonicClock,
  on,
  resolveEnv,
} from "../dist/esm/index.js";

import { FakeClock, makeEnv } from "./harness.ts";

describe("env", () => {
  it("reports no browser in Node and still resolves an environment", () => {
    assert.equal(isBrowser(), false);
    const env = resolveEnv();
    assert.equal(env.window, null);
    assert.equal(env.document, null);
    assert.equal(typeof env.now(), "number");
  });

  it("uses injected overrides", () => {
    const { window, document, clock } = makeEnv();
    clock.set(42);
    const env = resolveEnv({ window, document });
    assert.equal(env.window, window);
    assert.equal(env.document, document);
    assert.equal(env.now(), 42);
  });

  it("returns no-op unsubscribe for missing targets", () => {
    const remove = on(null, "click", () => {});
    assert.doesNotThrow(remove);
    remove();
  });

  it("adds and removes listeners", () => {
    const { window } = makeEnv();
    let calls = 0;
    const remove = on(window, "focus", () => {
      calls += 1;
    });
    window.emit("focus");
    assert.equal(calls, 1);
    remove();
    remove(); // idempotent
    window.emit("focus");
    assert.equal(calls, 1);
  });

  it("never lets the clock move backwards", () => {
    const values = [10, 5, 20];
    let index = 0;
    const clock = monotonicClock(() => values[index++] ?? 0);
    assert.equal(clock(), 10);
    assert.equal(clock(), 10);
    assert.equal(clock(), 20);
  });

  it("creates ids from crypto or a fallback", () => {
    const { window } = makeEnv();
    const env = resolveEnv({ window, document: window.document });
    const id = createId(env);
    assert.match(id, /^[0-9a-f-]{36}$/);

    const bare = resolveEnv({ window: null, document: null });
    const fallback = createId(bare);
    assert.ok(fallback.length > 4);
  });
});
