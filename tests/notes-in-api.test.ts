import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { agentValue, asAgent, asOwner, ownerValue, seedRoles } from "./helpers/access";
import { browserNoteSession } from "./helpers/noteSession";
import { startRedisRest } from "./helpers/redis-rest";
import { digest, OWNER_COOKIE, ownerOrigin } from "../app/lib/ownerKeys";
import { storagePrefix } from "../app/lib/namespace";

const contentOnlyToken = "c".repeat(43);

let fixture: Awaited<ReturnType<typeof startRedisRest>>;

before(async () => {
  fixture = await startRedisRest();
  process.env.KV_REST_API_URL = fixture.url;
  process.env.KV_REST_API_TOKEN = "synthetic";
  process.env.VERCEL_ENV = "preview";
  process.env.MARKER_ORIGIN = "https://marker.example.test";
  await seedRoles(fixture);
  process.env.MARKER_AGENT_TOKENS = JSON.stringify([
    { name: "review-fixture", sha256: digest(agentValue), scopes: ["comments"] },
    { name: "content-only-fixture", sha256: digest(contentOnlyToken), scopes: ["content"] },
  ]);
});

after(async () => {
  await fixture.close();
});

test("notes-in POST/GET enforces auth, idempotency per rev, and never leaks raw keys", async () => {
  const { GET, POST } = await import("../app/api/notes-in/route");
  const { writeNote } = await import("../app/lib/notes");
  const secretKey = "super-secret-bearer-key-12345";
  const created = await writeNote(secretKey, "# Weekend Plan\n\nBody text", { ifRev: 0 });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("seed failed");

  const session = browserNoteSession(secretKey);

  // Unauthenticated requests are rejected.
  const anonPost = await POST(new NextRequest(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json", ...session.headers },
    body: JSON.stringify({}),
  }));
  assert.equal(anonPost.status, 401);

  const anonGet = await GET(new NextRequest(`${ownerOrigin()}/api/notes-in`));
  assert.equal(anonGet.status, 401);

  // Wrong-scope agent token (content only, no comments scope) is rejected.
  const wrongScopeGet = await GET(new NextRequest(`${ownerOrigin()}/api/notes-in`, {
    method: "GET",
    headers: { "x-marker-agent": contentOnlyToken },
  }));
  assert.equal(wrongScopeGet.status, 403);
  const wrongScopePost = await POST(new NextRequest(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-marker-agent": contentOnlyToken },
    body: JSON.stringify({ key: secretKey }),
  }));
  assert.equal(wrongScopePost.status, 403);

  // Owner POST without matching Origin is rejected (CSRF).
  const badOrigin = await POST(new NextRequest(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example",
      ...session.headers,
      cookie: `${session.headers.cookie}; ${OWNER_COOKIE}=${ownerValue}`,
    },
    body: JSON.stringify({}),
  }));
  assert.equal(badOrigin.status, 403);

  // First owner tap records the event (201) and returns note_id + title.
  const first = await POST(asOwner(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json", ...session.headers },
    body: JSON.stringify({}),
  }));
  assert.equal(first.status, 201);
  assert.equal(first.headers.get("Cache-Control"), "no-store, private");
  assert.match(first.headers.get("X-Robots-Tag")!, /noindex/);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.already_sent, false);
  assert.equal(firstBody.event.note_id, created.storageId);
  assert.equal(firstBody.event.title, "Weekend Plan");
  assert.equal(firstBody.event.rev, 1);
  assert.equal(firstBody.event.actor, "owner");
  assert.equal(firstBody.event.id, `${created.storageId}:rev:1:owner`);
  assert.equal(JSON.stringify(firstBody).includes(secretKey), false);

  // Second tap on the same rev is an idempotent no-op (200, already_sent: true).
  const second = await POST(asOwner(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json", ...session.headers },
    body: JSON.stringify({}),
  }));
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.ok, true);
  assert.equal(secondBody.already_sent, true);
  assert.equal(secondBody.event.id, firstBody.event.id);

  // Comments-scoped agent can read the queue and sees exactly 1 event, with no raw key.
  const listRes = await GET(asAgent(`${ownerOrigin()}/api/notes-in`, { method: "GET" }));
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.events.length, 1);
  assert.equal(listBody.events[0].id, `${created.storageId}:rev:1:owner`);
  assert.equal(listBody.events[0].title, "Weekend Plan");
  assert.equal(JSON.stringify(listBody).includes(secretKey), false);

  // An agent POST at the same rev is isolated by actor and does not collide with owner's dedupe key.
  const agentPost = await POST(asAgent(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: secretKey }),
  }));
  assert.equal(agentPost.status, 201);
  const agentPostBody = await agentPost.json();
  assert.equal(agentPostBody.event.actor, "agent");
  assert.equal(agentPostBody.event.id, `${created.storageId}:rev:1:agent`);

  // Also verify raw Redis event list contains no secretKey.
  const rawStored = await fixture.client.lRange(`${storagePrefix()}notes_in:events`, 0, -1);
  assert.equal(rawStored.length, 2);
  assert.equal(rawStored.every((entry: string) => !entry.includes(secretKey)), true);

  // After a rev bump (new comment or edit), tapping again records a new event (201).
  const updated = await writeNote(secretKey, "# Weekend Plan\n\nUpdated body", { ifRev: 1 });
  assert.equal(updated.ok, true);
  const third = await POST(asOwner(`${ownerOrigin()}/api/notes-in`, {
    method: "POST",
    headers: { "content-type": "application/json", ...session.headers },
    body: JSON.stringify({}),
  }));
  assert.equal(third.status, 201);
  const thirdBody = await third.json();
  assert.equal(thirdBody.already_sent, false);
  assert.equal(thirdBody.event.rev, 2);
  assert.equal(thirdBody.event.id, `${created.storageId}:rev:2:owner`);

  const listAfter = await (await GET(asAgent(`${ownerOrigin()}/api/notes-in`, { method: "GET" }))).json();
  assert.equal(listAfter.events.length, 3);
  assert.equal(listAfter.events[0].rev, 2);
  assert.equal(listAfter.events[1].rev, 1);
});
