import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { browserNoteSession } from "./helpers/noteSession";
import { agentValue, asAgent, asOwner, seedRoles } from "./helpers/access";
import { startRedisRest } from "./helpers/redis-rest";
import { R2_TEST_ENV } from "./helpers/r2-mock";
import { digest, ownerOrigin, sessionKey } from "../app/lib/ownerKeys";
import { generateRandomKey, normalizeKey } from "../app/lib/key";
import { storagePrefix } from "../app/lib/namespace";

let fixture: Awaited<ReturnType<typeof startRedisRest>>;
const key = "matrix";
const creator = "synthetic-folder-id-for-tests";
const route = (path: string) => import(`../app/${path}/route`);
const roles = ["anonymous", "link", "agent", "owner"] as const;
type Role = typeof roles[number];

before(async () => {
  fixture = await startRedisRest();
  Object.assign(process.env, R2_TEST_ENV, {
    KV_REST_API_URL: fixture.url, KV_REST_API_TOKEN: "synthetic", VERCEL_ENV: "preview",
    R2_ENDPOINT: "https://storage.example.test", MARKER_ORIGIN: "https://marker.example.test",
  });
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.CRON_SECRET;
  await seedRoles(fixture);
});
after(async () => { await fixture.close(); });

function request(role: Role, path: string, method: string, body?: unknown) {
  const noteHeaders = role === "anonymous" ? {} : browserNoteSession(key).headers;
  const init = {
    method,
    headers: {
      "content-type": "application/json",
      ...noteHeaders,
      ...(role !== "anonymous" && { authorization: `Bearer ${creator}`, cookie: `${noteHeaders.cookie}; marker_creator=${creator}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  const url = `${ownerOrigin()}/${path}`;
  if (role === "agent") return asAgent(url, init);
  if (role === "owner") return asOwner(url, init);
  return new NextRequest(url, init);
}

const op = { action: "create", start: 0, end: 4, text: "Review" };
type Row = [string, string, unknown, number[]];
// Status columns: no credential, note + folder proof, full agent + proof, owner + proof.
// 400/404/415 in a permitted column exercise input validation without paid egress.
const ownerOnly = (ok = 200) => [401, 401, 403, ok];
const scoped = [401, 401, 200, 200];
const read = [409, 200, 200, 200];
const rows: Row[] = [
  ["api/session", "GET", undefined, read],
  ["api/session", "POST", { key, persist: true }, [200, 200, 200, 200]],
  ["api/session", "DELETE", undefined, read],
  ["api/content", "GET", undefined, read],
  ["api/content", "POST", { content: "Edit", if_rev: 1 }, scoped],
  ["api/content", "PATCH", { new_key: "matrix-renamed" }, ownerOnly()],
  ["api/content", "DELETE", undefined, ownerOnly()],
  ["api/content/duplicate", "POST", undefined, ownerOnly()],
  ["api/revision", "GET", undefined, read],
  ["api/comments", "GET", undefined, read],
  ["api/comments", "POST", { if_rev: 1, operations: [op] }, scoped],
  ["api/notes-in", "GET", undefined, scoped],
  ["api/notes-in", "POST", {}, [401, 401, 201, 201]],
  ["api/drafts", "GET", undefined, scoped],
  ["api/drafts", "POST", { if_rev: 1, changes: [] }, [401, 401, 400, 400]],
  ["api/meta", "PATCH", { seen: true }, scoped],
  ["api/assets", "POST", { content_type: "image/png", size: 15 }, scoped],
  ["api/assets/urls", "GET", undefined, read],
  ["api/transcribe", "POST", {}, ownerOnly(415)],
  ["api/emoji-suggest", "POST", { selection: "Test", context: "Test" }, ownerOnly()],
  ["api/tap-select", "POST", { context: "Test", candidates: [{ start: 0, end: 4, kind: "word", text: "Test" }] }, ownerOnly()],
  ["api/creator", "GET", undefined, ownerOnly()],
  ["api/creator/session", "POST", { creator_id: creator }, ownerOnly()],
  ["api/creator/session", "DELETE", undefined, ownerOnly()],
  ["api/creator/folders", "GET", undefined, ownerOnly()],
  ["api/creator/folders", "POST", { forget: "missing" }, ownerOnly(404)],
  ["c/enter", "GET", undefined, [303, 303, 303, 303]],
  ["c/folder/[ref]", "GET", undefined, ownerOnly(303)],
  ["c/open/[ref]", "GET", undefined, ownerOnly(303)],
  ["api/cron/assets-sweep", "GET", undefined, [401, 401, 401, 401]],
];

test("every HTTP method on every API and folder handler has an access test", async () => {
  const routes = ["api", "c"].flatMap(dir => readdirSync(`app/${dir}`, { recursive: true, encoding: "utf8" })
    .filter(file => /(^|\/)route\.tsx?$/.test(file)).map(file => `${dir}/${file}`.replace(/\/route\.tsx?$/, "")));
  const methods = (await Promise.all(routes.map(async name => {
    return Object.keys(await route(name))
      .filter(method => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method))
      .map(method => `${method} /${name}`);
  }))).flat();
  const covered = [...rows.map(([path, method]) => `${method} /${path}`), "POST /api/owner"];
  assert.deepEqual(covered.sort(), methods.sort());
});

test("new share keys are long and URL-safe, and existing short keys still resolve", () => {
  assert.match(generateRandomKey(), /^[A-Za-z0-9_-]{24}$/);
  assert.equal(normalizeKey("  old  "), "old");
});

test("all four roles need a real setup ceremony to enroll an owner", async () => {
  const { POST } = await route("api/owner");
  for (const role of roles) {
    const req = request(role, "api/owner", "POST", { action: "register-options" });
    req.headers.set("origin", ownerOrigin());
    assert.equal((await POST(req)).status, 403, role);
  }
});

async function seedNote() {
  const { POST } = await route("api/content");
  await fixture.client.del(`${storagePrefix()}note:${key}`);
  const result = await POST(request("agent", "api/content", "POST", {
    content: "Test\n\n- [ ] Check", creator_id: creator, creator_name: "Fixture folder", tags: ["private"],
  }));
  assert.equal(result.status, 200);
}

for (const [path, method, body, expected] of rows) {
  test(`${method} /${path} checks all four roles`, async () => {
    const handler = (await route(path))[method];
    for (const [i, role] of roles.entries()) {
      await seedNote();
      const { creatorHash, noteRef, folderRef } = await import("../app/lib/creators");
      const cid = creatorHash(creator);
      const ref = path.includes("folder") ? folderRef(cid) : noteRef(cid, key);
      const req = request(role, path, method, body);
      fixture.commands.length = 0;
      const result = await handler(req, { params: Promise.resolve({ ref }) });
      assert.equal(result.status, expected[i], role);
      if (path === "c/enter") assert.equal(result.headers.get("location")?.includes("enter=1"), role !== "owner");
      if (path === "c/open/[ref]" && role === "owner") assert.match(result.headers.get("location"), /^\/n\//);
      if (result.status === 401 || result.status === 403 || (path === "c/enter" && role !== "owner")) {
        assert.equal(req.bodyUsed, false, "gate precedes parsing");
        assert.equal(fixture.commands.length, 0, "no data access before authorization");
        assert.equal(result.headers.has("set-cookie"), false);
      }
    }
  });
}

test("legacy link and explicit key still read, but cannot mutate, label an agent as the owner or expose drafts", async () => {
  await seedNote();
  const content = await route("api/content");
  const comments = await route("api/comments");
  const drafts = await route("api/drafts");
  const get = async (role: Role) => (await content.GET(request(role, "api/content", "GET"))).json();
  const block = (await (await drafts.GET(request("owner", "api/drafts", "GET"))).json()).blocks[0];
  const saved = await drafts.POST(request("owner", "api/drafts", "POST", {
    if_rev: 1, changes: [{ block_id: block.id, selections: ["Check"], free_text: "" }],
  }));
  assert.equal(saved.status, 200);
  const result = await comments.POST(request("agent", "api/comments", "POST", { if_rev: 2, operations: [op] }));
  assert.equal((await result.json()).comments[0].messages[0].author, "Agent");
  const linked = await get("link");
  assert.deepEqual(linked.responses, []);
  assert.deepEqual(linked.tags, []);
  assert.equal(linked.creator_folder_href, null);
  assert.equal(linked.seen_at, null);
  assert.equal((await get("agent")).unseen, true);
  const publicComments = await (await comments.GET(request("anonymous", "api/comments?key=matrix", "GET"))).json();
  assert.equal(publicComments.comments.length, 1);
  assert.deepEqual(publicComments.responses, []);
  for (const mode of ["overwrite", "append", "prepend"]) {
    assert.equal((await content.POST(request("anonymous", "api/content", "POST", { key, mode, content: "x", ttl: 1 }))).status, 401);
  }
  const owner = await get("owner");
  assert.equal(owner.responses.length, 1);
  assert.equal(owner.unseen, false);
  assert.deepEqual(owner.tags, ["private"]);
  assert.equal(owner.rev, 3);
  await fixture.client.set(`${storagePrefix()}content:legacy`, "Legacy body");
  const legacy = await content.GET(request("anonymous", "api/content?key=legacy", "GET"));
  assert.equal((await legacy.json()).content, "Legacy body");
});

test("separate scopes for metadata, expiry, files, drafts and combined comment edits", async () => {
  await seedNote();
  const content = await route("api/content");
  const comments = await route("api/comments");
  const token = "t".repeat(43);
  const send = (path: string, scopes: string[], body: unknown, role: Role = "agent") => {
    const req = request(role, path, "POST", body);
    process.env.MARKER_AGENT_TOKENS = JSON.stringify([{ name: "limited", sha256: digest(token), scopes }]);
    req.headers.set("x-marker-agent", token);
    return req;
  };
  try {
    for (const extra of [{ ttl: 1 }, { ttl: null }, { ttl: 0 }, { tags: ["new"] }, { creator_id: true }]) {
      assert.equal((await content.POST(send("api/content", ["content"], { content: "Edit", ...extra }))).status, 403);
    }
    for (const path of ["api/drafts", "api/assets", "api/comments", "api/content/duplicate"]) {
      assert.equal((await (await route(path)).POST(send(path, ["content"], {}))).status, 403);
    }
    const edit = { if_rev: 1, operations: [op], content: "Changed" };
    for (const scopes of [["content"], ["comments"], ["comments", "all"]]) {
      const response = await comments.POST(send("api/comments", scopes, edit));
      assert.equal(response.status, scopes.includes("all") ? 401 : 403);
    }
    const combined = await comments.POST(send("api/comments", ["comments", "content"], edit));
    assert.equal(combined.status, 200);
    assert.deepEqual((await combined.json()).responses, []);
    const append = await content.POST(send("api/content", ["content", "expiry"], { if_rev: 2, mode: "append", ttl: 600, content: "!" }));
    assert.equal(append.status, 200);
    assert.equal((await content.POST(send("api/content", ["content"], { if_rev: 2, content: "stale" }))).status, 409);
    const bad = send("api/content", ["content"], { content: "bad" }, "owner");
    bad.headers.set("x-marker-agent", "invalid");
    assert.equal((await content.POST(bad)).status, 401, "a bad token cannot fall through to a browser session");
    process.env.MARKER_AGENT_TOKENS = "invalid";
    assert.equal((await content.POST(request("agent", "api/content", "POST", { content: "bad" }))).status, 401);
  } finally { await seedRoles(fixture); }
});

test("session writes check the configured origin and a live Redis session", async () => {
  await seedNote();
  const { POST } = await route("api/content");
  for (const origin of ["https://other.test", "null", ""]) {
    const req = request("owner", "api/content", "POST", { content: "no" });
    req.headers.set("origin", origin);
    req.headers.set("x-forwarded-host", "other.test");
    assert.equal((await POST(req)).status, 403);
  }
  const cross = request("owner", "api/content", "POST", { content: "no" });
  cross.headers.set("sec-fetch-site", "cross-site");
  assert.equal((await POST(cross)).status, 403);
  const expired = request("link", "api/content", "POST", { content: "no" });
  expired.cookies.set("__Host-marker-owner", agentValue);
  assert.equal(await fixture.client.exists(sessionKey(agentValue)), 0);
  assert.equal((await POST(expired)).status, 401);
});

test("only referenced asset URLs reach link holders", async () => {
  await seedNote();
  const assets = await route("api/assets");
  const urls = await route("api/assets/urls");
  const content = await route("api/content");
  const reserve = async () => (await (await assets.POST(request("agent", "api/assets", "POST", { content_type: "image/png", size: 100 }))).json());
  const first = await reserve();
  await reserve();
  assert.equal((await content.POST(request("agent", "api/content", "POST", { content: first.markdown }))).status, 200);
  for (const role of ["owner", "agent", "link"] as const) {
    const count = role === "link" ? 1 : 2;
    const data = await (await urls.GET(request(role, "api/assets/urls", "GET"))).json();
    assert.equal(Object.keys(data.urls).length, count);
    const detail = await (await content.GET(request(role, "api/content", "GET"))).json();
    assert.equal(detail.assets.length, count);
  }
});
