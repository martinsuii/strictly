import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { filterHiddenEntities, isVisibleEntity } from "../dist/esm/index.js";

interface Entity {
  readonly id: string;
  readonly hidden?: boolean;
}

const entities: Entity[] = [
  { id: "player" },
  { id: "mirage:1", hidden: true },
  { id: "npc", hidden: false },
  { id: "mirage:2", hidden: true },
];

describe("filterHiddenEntities", () => {
  it("drops only entities flagged hidden", () => {
    assert.deepEqual(
      filterHiddenEntities(entities).map((entity) => entity.id),
      ["player", "npc"],
    );
  });

  it("preserves order and object identity", () => {
    const visible = filterHiddenEntities(entities);
    assert.equal(visible[0], entities[0]);
    assert.equal(visible[1], entities[2]);
  });

  it("returns an empty array when everything is hidden", () => {
    assert.deepEqual(filterHiddenEntities([{ id: "a", hidden: true }]), []);
  });

  it("handles plain objects without the hidden field", () => {
    const plain: { id: string } = { id: "a" };
    assert.equal(filterHiddenEntities([plain]).length, 1);
    assert.deepEqual(filterHiddenEntities([]), []);
  });

  it("exposes the predicate for renderer guards", () => {
    assert.equal(isVisibleEntity({}), true);
    assert.equal(isVisibleEntity({ hidden: false }), true);
    assert.equal(isVisibleEntity({ hidden: true }), false);
  });
});
