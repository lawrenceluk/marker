import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutRail } from "../app/lib/comment-rail";

test("the rail starts at zero and measures only as far as its last preview", () => {
  assert.deepEqual(layoutRail([]), { tops: new Map(), height: 0 });
  const { tops, height } = layoutRail([{ id: "first", anchor: -5, height: 37.5 }]);
  assert.equal(tops.get("first"), 0);
  assert.equal(height, 37.5);
});

test("close anchors push down in reading order without shifting distant previews", () => {
  const previews = [
    { id: "late", anchor: 500, height: 80 },
    { id: "first", anchor: 20.5, height: 100 },
    { id: "second", anchor: 20.5, height: 45.25 },
    { id: "third", anchor: 42, height: 60 },
  ];
  const { tops, height } = layoutRail(previews);
  assert.deepEqual([...tops], [["first", 20.5], ["second", 136.5], ["third", 197.75], ["late", 500]]);
  assert.equal(height, 580);
  assert.equal(previews[0].id, "late");
});

test("a slot keeps exact gaps, including when a preceding collision pushes a card into it", () => {
  const previews = [
    { id: "above", anchor: 0, height: 44 },
    { id: "middle", anchor: 4, height: 44 },
    { id: "below", anchor: 90, height: 44 },
  ];
  const slot = { top: 60, bottom: 108 };
  assert.deepEqual([...layoutRail(previews, slot).tops.values()], [0, 124, 184]);
  assert.deepEqual([...layoutRail(previews, { top: 104, bottom: 440 }).tops.values()], [0, 456, 516]);
  assert.deepEqual([...layoutRail(previews).tops.values()], [0, 60, 120]);
  assert.deepEqual([...layoutRail(previews, { top: -80, bottom: -16 }).tops.values()], [0, 60, 120]);
});
