import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchesSecret } from "../app/lib/ownerKeys";

test("credential tool keeps values off stdout and the publisher preload sends them only to the Marker API", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marker-preload-"));
  const original = globalThis.fetch;
  const originalFile = process.env.MARKER_AGENT_TOKEN_FILE;
  try {
    for (const kind of ["owner", "agent"]) {
      const args = kind === "agent" ? ["publisher", "content", "meta"] : [];
      const output = execFileSync(process.execPath, ["scripts/new-credential.mjs", kind, join(dir, kind), ...args]);
      assert.equal(output.length, 0);
      const secretFile = join(dir, kind, kind === "agent" ? "token" : "code");
      const verifier = readFileSync(join(dir, kind, "verifier"), "utf8");
      const secret = readFileSync(secretFile, "utf8");
      assert.equal(statSync(secretFile).mode & 0o777, 0o600);
      assert.ok(matchesSecret(secret, kind === "owner" ? verifier : JSON.parse(verifier)[0].sha256));
      assert.ok(!verifier.includes(secret));
    }
    const file = join(dir, "agent", "token");
    process.env.MARKER_AGENT_TOKEN_FILE = file;
    const token = readFileSync(file, "utf8");
    globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      return Response.json({
        attached: headers.get("x-marker-agent") === token,
        creator: headers.get("authorization") === "Bearer folder-proof",
        binding: headers.has("x-marker-note"),
        redirects: init?.redirect,
      });
    };
    const script = new URL("../scripts/marker-agent.mjs", import.meta.url);
    chmodSync(file, 0o644);
    await assert.rejects(import(script.href + "?invalid"), /0600/);
    chmodSync(file, 0o600);
    await import(script.href);
    const headers = { authorization: "Bearer folder-proof", "x-marker-note": "binding" };
    const marker = "https://marker.luk.xyz";
    const result = await (await fetch(marker + "/api/content", { headers, method: "POST" })).json();
    assert.deepEqual(result, { attached: true, creator: true, binding: true, redirects: "error" });
    assert.ok((await (await fetch(new Request(marker + "/api/meta", { method: "PATCH", headers }))).json()).attached);
    for (const url of ["https://storage.example/api/content", "https://marker.luk.xyz.example/api/content",
      "http://marker.luk.xyz/api/content", marker + "/api/session", marker + "/api/owner", marker + "/api/creator", marker + "/"]) {
      assert.equal((await (await fetch(url)).json()).attached, false);
    }
  } finally {
    globalThis.fetch = original;
    if (originalFile === undefined) delete process.env.MARKER_AGENT_TOKEN_FILE;
    else process.env.MARKER_AGENT_TOKEN_FILE = originalFile;
    rmSync(dir, { recursive: true, force: true });
  }
});
