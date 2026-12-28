import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";

test("app/tokens.css matches design/tokens.json without drift", () => {
  const script = path.resolve(process.cwd(), "scripts", "generate-tokens.mjs");
  const out = execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" });
  assert.match(out, /matches design\/tokens\.json/);
});
