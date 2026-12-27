import { asOwner, seedRoles } from "./helpers/access";
import assert from "node:assert/strict";
import { test } from "node:test";
import { startRedisRest } from "./helpers/redis-rest";

test("image review commits in the note revision, keeps ordinary threads, and follows the note lifecycle", async () => {
  const fixture = await startRedisRest();
  process.env.KV_REST_API_URL = fixture.url;
  process.env.KV_REST_API_TOKEN = "synthetic";
  process.env.VERCEL_ENV = "preview";
  await seedRoles(fixture);
  try {
    const { GET, POST } = await import("../app/api/comments/route");
    const notes = await import("../app/lib/notes");
    const { browserNoteSession } = await import("./helpers/noteSession");
    const browser = browserNoteSession("review");
    const post = (body: Record<string, unknown>, headers = browser.headers) => POST(asOwner(
      "http://localhost/api/comments",
      { method: "POST", headers, body: JSON.stringify(body) },
    ));
    const get = async (key = "review", status = "all") => (await GET(asOwner(
      `http://localhost/api/comments?key=${key}&status=${status}`,
    ))).json();

    const uploaded = "marker-asset:WKLBSZ3UJgWykqFHyXM2qQ";
    const external = "https://example.test/photo.png";
    const content = `Note\n\n![One](${uploaded})\n\n![Two](${external})`;
    await notes.writeNote("review", content, { ttl: 90 });
    await notes.writeNote("other", content);
    const starting = await get();
    assert.equal(starting.rev, 1);
    assert.deepEqual(starting.image_review, []);
    assert.deepEqual(starting.comments, []);
    const point = { x: 0.25, y: 0.75 };
    const draw = { action: "draw", id: crypto.randomUUID(), image_id: uploaded, points: [point] };
    const pin = { action: "pin", id: crypto.randomUUID(), image_id: external, point, text: "Move this" };
    const text = { action: "create", start: 0, end: 4, text: "Text comment" };
    assert.equal((await post({ if_rev: 1, operations: [draw] })).status, 400);
    assert.equal((await post({
      key: "other", if_rev: 1, review_note: starting.review_note, operations: [draw],
    }, {})).status, 409);
    assert.deepEqual((await get("other")).image_review, []);

    const payload = { if_rev: 1, review_note: starting.review_note };
    const invalid = await post({ ...payload, operations: [draw, { ...pin, point: { x: 1.1, y: 0 } }] });
    assert.equal(invalid.status, 400);
    assert.deepEqual((await get()).image_review, []);

    const [a, b] = await Promise.all([
      post({ ...payload, operations: [draw, pin, text] }),
      post({ ...payload, operations: [draw, pin, text] }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal((await (a.status === 409 ? a : b).json()).rev, 2);
    const saved = await get();
    assert.equal(saved.rev, 2);
    assert.equal(saved.comments.length, 2);
    assert.equal(saved.comments[0].messages[0].author, "You");
    assert.deepEqual(saved.comments[0].image_pin, { image_id: external, point, label: "Two" });
    assert.equal(saved.comments[1].image_pin, undefined);
    assert.equal(saved.image_review.length, 1);
    assert.equal(saved.image_review[0].id, draw.id);
    assert.equal(saved.image_review[0].image_id, uploaded);

    const replied = await post({ if_rev: 2, operations: [
      { action: "reply", id: pin.id, text: "Reviewed" },
      { action: "resolve", id: pin.id },
    ] });
    assert.equal(replied.status, 200);
    assert.equal((await get("review", "open")).comments.length, 1);
    const resolved = (await get("review", "resolved")).comments[0];
    assert.equal(resolved.id, pin.id);
    assert.equal(resolved.messages.at(-1).text, "Reviewed");
    assert.equal((await post({ if_rev: 3, operations: [{ action: "reopen", id: pin.id }] })).status, 200);
    await notes.writeNote("review", `![Changed alt](${external})\n\n${content}`, { ifRev: 4 });
    const moved = await get();
    assert.equal(moved.comments[0].location.start, 0);
    assert.deepEqual(moved.image_review, saved.image_review);
    await notes.renameNote("review", "renamed");
    const renamed = await get("renamed");
    assert.ok((await notes.readNote("renamed"))!.expiresAt! > Date.now());
    assert.equal(renamed.comments[0].id, pin.id);
    assert.deepEqual(renamed.image_review, saved.image_review);

    await notes.deleteNote("review");
    await notes.writeNote("review", content);
    assert.equal((await post({ ...payload, operations: [pin] })).status, 409);
    const recreated = await get();
    assert.equal(recreated.rev, 1);
    assert.deepEqual(recreated.image_review, []);
    assert.deepEqual(recreated.comments, []);
  } finally {
    await fixture.close();
  }
});
