import test from "node:test";
import assert from "node:assert/strict";
import { computeRestoreDelta } from "../app/lib/readingAnchor";

test("computeRestoreDelta suppresses sub-pixel jitter and returns exact integer scroll delta", () => {
  assert.equal(computeRestoreDelta(20.4, 20.0), 0);
  assert.equal(computeRestoreDelta(19.6, 20.0), 0);
  assert.equal(computeRestoreDelta(148.4, 20.0), 128);
  assert.equal(computeRestoreDelta(-64.2, 20.0), -84);
});
