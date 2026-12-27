import { asOwner, ownerValue, seedRoles } from "./helpers/access";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionKey } from "../app/lib/ownerKeys";
import { startRedisRest } from "./helpers/redis-rest";
import { startTranscriberMock } from "./helpers/transcriber-mock";
import { encodeWav } from "../app/lib/wav";

const wav = encodeWav(new Float32Array(1_600).fill(0.5));

test("transcription: note authorization, bounds, provider failures, rate limit, nothing stored", async () => {
  const fixture = await startRedisRest();
  const provider = await startTranscriberMock();
  Object.assign(process.env, {
    KV_REST_API_URL: fixture.url, KV_REST_API_TOKEN: "synthetic", VERCEL_ENV: "preview", TRANSCRIBE_URL: provider.url, TRANSCRIBE_SECRET: "synthetic-test-only",
  });
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args) => { logged.push(args); };
  await seedRoles(fixture);
  try {
    const notes = await import("../app/lib/notes");
    const { POST } = await import("../app/api/transcribe/route");
    const { MAX_AUDIO_BYTES, HOURLY_LIMIT, DAILY_LIMIT } = await import("../app/lib/transcribe");
    const { browserNoteSession } = await import("./helpers/noteSession");
    const next = (replies: unknown[]) => fetch(`${provider.url}/next`, { method: "POST", body: JSON.stringify(replies) });
    const calls = async () => (await fetch(`${provider.url}/calls`)).json();
    const post = (options: { key?: string; body?: BodyInit; headers?: Record<string, string>; ip?: string } = {}) =>
      POST(asOwner(`http://localhost/api/transcribe${options.key === undefined ? "?key=fixture" : options.key && `?key=${options.key}`}`, {
        method: "POST",
        headers: {
          "Content-Type": "audio/wav",
          "x-forwarded-for": options.ip ?? "192.0.2.1",
          ...options.headers,
        },
        body: options.body ?? wav,
      }));
    await notes.writeNote("fixture", "hello world", { ifRev: 0, ttl: 90 });

    await next([]);
    assert.equal((await post({ key: "" })).status, 409, "no note session");
    assert.equal((await post({ key: "no-such-note" })).status, 404, "a well-formed key alone buys nothing");
    for (const body of ["", "spoken audio", wav.slice(0, 44), wav.slice(0, -2), wav.with(20, 2), wav.with(24, 1)])
      assert.equal((await post({ body: body as BodyInit })).status, 415, "only the exact format, whose size is its duration");
    assert.equal((await post({ body: new Uint8Array(MAX_AUDIO_BYTES + 1) })).status, 413);
    delete process.env.TRANSCRIBE_SECRET;
    assert.equal((await post()).status, 503);
    process.env.TRANSCRIBE_SECRET = "synthetic-test-only";
    assert.deepEqual(await calls(), [], "rejected requests never reach the provider");

    await next([{ text: "  Tighten this.  " }, { text: "From a browser" }, { text: "" }, { status: 429 }]);
    const ok = await post();
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store, private");
    assert.deepEqual(await ok.json(), { text: "Tighten this." });
    const cookie = await post({ key: "", headers: browserNoteSession("fixture").headers });
    assert.deepEqual(await cookie.json(), { text: "From a browser" });
    assert.deepEqual(await (await post()).json(), { text: "" });
    const failed = await post();
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { error: "Couldn't transcribe that. Try again.", reason: "429 rate_limit_exceeded" });
    assert.deepEqual((await calls())[0], { mediaType: "audio/wav", bytes: wav.length });
    assert.deepEqual(logged, [["Transcription failed:", "429 rate_limit_exceeded"]]);

    const note = await notes.readNote("fixture", true);
    assert.equal(note!.rev, 1, "transcribing changes nothing on the note");
    assert.ok(!JSON.stringify(await fixture.client.hGetAll((await fixture.client.keys("*note:fixture"))[0])).includes("RIFF"));
    const stored = await fixture.client.keys("*");
    assert.deepEqual(stored.filter((key: string) => !/note:|trl:/.test(key) && key !== sessionKey(ownerValue)), []);

    await next([]);
    const limited = [];
    for (let i = 0; i <= HOURLY_LIMIT; i++) limited.push((await post({ ip: "192.0.2.2" })).status);
    assert.equal(limited.at(-2), 200);
    assert.equal(limited.at(-1), 429);
    assert.equal((await calls()).length, HOURLY_LIMIT);
    await fixture.client.set((await fixture.client.keys("*trl:all"))[0], String(DAILY_LIMIT));
    assert.equal((await post({ ip: "192.0.2.3" })).status, 429, "everyone shares a daily ceiling");
  } finally {
    console.error = consoleError;
    await provider.close();
    await fixture.close();
  }
});
