import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FrameGuard, compileSchema, s } from "../dist/esm/index.js";

const MoveSchema = s.object({
  v: s.literal(1),
  type: s.literal("move"),
  seq: s.number({ integer: true, min: 0 }),
  x: s.number({ min: -512, max: 512 }),
  y: s.number({ min: -512, max: 512 }),
  tag: s.string({ maxLength: 8 }),
  mode: s.enum(["walk", "run"]),
  extra: s.nullable(s.boolean()),
});

describe("FrameGuard", () => {
  it("parses and validates a well-formed frame", () => {
    const guard = new FrameGuard<{ x: number; y: number }>({ schema: MoveSchema });
    const result = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: 1, y: 2, tag: "abc", mode: "run", extra: null }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.x, 1);
      assert.ok(result.bytes > 0);
    }
  });

  it("rejects oversized frames on byte length alone", () => {
    const guard = new FrameGuard({ maxBytes: 16 });
    const result = guard.parse("x".repeat(17));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "oversized_frame");
      assert.equal(result.bytes, 17);
    }
  });

  it("counts UTF-8 bytes, not characters", () => {
    const guard = new FrameGuard({ maxBytes: 4 });
    const result = guard.parse("ééé"); // 6 bytes, 3 chars
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.bytes, 6);
  });

  it("rejects invalid UTF-8 bytes", () => {
    const guard = new FrameGuard();
    const result = guard.parse(new Uint8Array([0xff, 0xfe, 0xfd]));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "malformed_frame");
  });

  it("rejects malformed JSON", () => {
    const guard = new FrameGuard();
    for (const input of ["{", '{"a":}', "", "not json", '{"a":1,}']) {
      const result = guard.parse(input);
      assert.equal(result.ok, false, `accepted ${JSON.stringify(input)}`);
      if (!result.ok) assert.equal(result.code, "malformed_frame");
    }
  });

  it("rejects excessive JSON depth before parsing", () => {
    const guard = new FrameGuard({ maxDepth: 3 });
    const deep = `${"[".repeat(10)}0${"]".repeat(10)}`;
    const result = guard.parse(deep);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "too_deep");
  });

  it("rejects documents with too many keys", () => {
    const guard = new FrameGuard({ maxKeys: 4 });
    const wide = JSON.stringify({ a: 1, b: 2, c: 3, d: 4, e: 5 });
    const result = guard.parse(wide);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "too_many_keys");
  });

  it("rejects wrong primitive types with a path", () => {
    const guard = new FrameGuard({ schema: MoveSchema });
    const result = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: "nope", y: 0, tag: "", mode: "walk", extra: null }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "schema_violation");
      assert.equal(result.path, "x");
      assert.equal(result.expected, "finite number");
    }
  });

  it("rejects unknown keys", () => {
    const guard = new FrameGuard({ schema: MoveSchema });
    const result = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: 0, y: 0, tag: "", mode: "walk", extra: null, cheat: true }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.path, "cheat");
  });

  it("rejects NaN/Infinity and out-of-range numbers", () => {
    const guard = new FrameGuard({ schema: MoveSchema });
    const infinite = guard.parse(
      '{"v":1,"type":"move","seq":1,"x":1e999,"y":0,"tag":"","mode":"walk","extra":null}',
    );
    assert.equal(infinite.ok, false);
    if (!infinite.ok) assert.equal(infinite.expected, "finite number");

    const outOfRange = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: 9_999, y: 0, tag: "", mode: "walk", extra: null }),
    );
    assert.equal(outOfRange.ok, false);
    if (!outOfRange.ok) assert.match(outOfRange.expected ?? "", /<= 512/);
  });

  it("enforces string length and enum constraints", () => {
    const guard = new FrameGuard({ schema: MoveSchema });
    const longTag = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: 0, y: 0, tag: "123456789", mode: "walk", extra: null }),
    );
    assert.equal(longTag.ok, false);

    const badMode = guard.parse(
      JSON.stringify({ v: 1, type: "move", seq: 1, x: 0, y: 0, tag: "", mode: "fly", extra: null }),
    );
    assert.equal(badMode.ok, false);
  });

  it("supports arrays, tuples and unions", () => {
    const schema = s.object({
      ids: s.array(s.number({ integer: true }), { maxItems: 2 }),
      pair: s.tuple([s.string(), s.boolean()]),
      value: s.union([s.string({ maxLength: 2 }), s.number({ max: 5 })]),
    });
    const validate = compileSchema(schema);
    assert.equal(validate({ ids: [1, 2], pair: ["a", true], value: 3 }).ok, true);
    assert.equal(validate({ ids: [1, 2, 3], pair: ["a", true], value: 3 }).ok, false);
    assert.equal(validate({ ids: [], pair: ["a"], value: 3 }).ok, false);
    assert.equal(validate({ ids: [], pair: ["a", true], value: "toolong" }).ok, false);
  });

  it("does not allocate on the success path (stable result shape)", () => {
    const validate = compileSchema<{ a: number }>(s.object({ a: s.number() }));
    const first = validate({ a: 1 });
    const second = validate({ a: 2 });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(Object.keys(first).join(","), "ok,value");
  });
});
