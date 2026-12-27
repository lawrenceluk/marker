import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { asOwner, seedRoles } from "./helpers/access";
import { startRedisRest } from "./helpers/redis-rest";
import { tapCandidates } from "../app/lib/tap-select";

let fixture: Awaited<ReturnType<typeof startRedisRest>>;
let POST: typeof import("../app/api/tap-select/route").POST;
before(async () => {
  fixture = await startRedisRest();
  process.env.KV_REST_API_URL = fixture.url;
  process.env.KV_REST_API_TOKEN = "synthetic";
  for (const env of ["preview", "production"]) {
    process.env.VERCEL_ENV = env;
    await seedRoles(fixture);
  }
  ({ POST } = await import("../app/api/tap-select/route"));
});
after(async () => { await fixture.close(); });

const sample = {
  context: "One brief sentence. A focused clause, then another idea.",
  candidates: [
    { start: 20, end: 27, kind: "word", text: "focused" },
    { start: 20, end: 34, kind: "phrase", text: "focused clause" },
    { start: 18, end: 34, kind: "clause", text: "A focused clause" },
    { start: 18, end: 55, kind: "sentence", text: "A focused clause, then another idea." },
  ],
} as const;
function post(body: unknown = sample) {
  return POST(asOwner("http://localhost/api/tap-select", { method: "POST", body: JSON.stringify(body) }));
}

test("Choice ranking uses the same bounded request in Preview and Production", async () => {
  const oldEnv = process.env.VERCEL_ENV, oldKey = process.env.TYPESAFE_API_KEY, oldFetch = global.fetch;
  let calls = 0;
  let chosenText: string = sample.candidates[1].text;
  try {
    process.env.VERCEL_ENV = "preview";
    process.env.TYPESAFE_API_KEY = "synthetic-test-only";
    global.fetch = (async (_url, init) => {
      if (String(_url).startsWith(fixture.url)) return oldFetch(_url, init);
      calls++;
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.model, "jev-1.13.0");
      assert.deepEqual(Object.keys(payload).sort(), ["model", "questions", "state"]);
      assert.deepEqual(Object.keys(payload.state).sort(), ["nearby_passage", "tapped_text"]);
      assert.equal(payload.state.nearby_passage, sample.context);
      assert.equal(payload.state.tapped_text, "focused");
      assert.ok(!JSON.stringify(payload).includes("synthetic-test-only"));
      assert.equal(payload.questions.reaction.type, "choice");
      assert.equal(Object.keys(payload.questions.reaction.criteria).length, 24);
      assert.match(payload.questions.span.instructions, /shortest meaningful phrase/u);
      assert.match(payload.questions.span.instructions, /full sentence only/u);
      const criteria = payload.questions.span.criteria as Record<string, { quote: string; scope: string }>;
      assert.ok(Object.values(criteria).some(option => option.scope === "phrase"));
      const scores = Object.fromEntries(Object.entries(criteria).map(([label, option]) => [label, option.quote === chosenText ? .9 : .025]));
      const emojiScores = Object.fromEntries(Object.keys(payload.questions.reaction.criteria).map((label, index) => [label, index === 3 ? .7 : index === 6 ? .2 : index === 0 ? .1 : 0]));
      return new Response(JSON.stringify({ answers: { span: { type: "choice", probabilities: scores }, reaction: { type: "choice", probabilities: emojiScores } } }), { status: 200 });
    }) as typeof fetch;
    const success = await (await post()).json();
    assert.equal(success.ranking[0], 1);
    assert.deepEqual(success.emojis, ["😂", "🔥", "👍"]);
    assert.equal(success.suggested, true);
    assert.deepEqual(Object.keys(success), ["ranking", "emojis", "suggested"]);
    chosenText = sample.candidates[3].text;
    const fullSentence = await (await post()).json();
    assert.equal(fullSentence.ranking[0], 3, "an explicit full-sentence judgment remains possible");
    process.env.VERCEL_ENV = "production";
    const production = await (await post()).json();
    assert.equal(production.ranking[0], 3);
    assert.equal(calls, 3, "production uses the same approved request boundary");
  } finally {
    process.env.VERCEL_ENV = oldEnv;
    process.env.TYPESAFE_API_KEY = oldKey;
    global.fetch = oldFetch;
  }
});

test("the route rejects broader note context and candidate batches before egress", async () => {
  const oldEnv = process.env.VERCEL_ENV, oldKey = process.env.TYPESAFE_API_KEY, oldFetch = global.fetch;
  let calls = 0;
  try {
    process.env.VERCEL_ENV = "production";
    process.env.TYPESAFE_API_KEY = "synthetic-test-only";
    global.fetch = (async (_url, init) => { if (String(_url).startsWith(fixture.url)) return oldFetch(_url, init); calls++; throw new Error("Unexpected egress"); }) as typeof fetch;
    assert.equal((await post({ ...sample, context: "x".repeat(2201) })).status, 400);
    assert.equal((await post({ ...sample, candidates: Array(16).fill(sample.candidates[0]) })).status, 400);
    assert.equal((await post({ ...sample, candidates: [{ ...sample.candidates[0], text: "x".repeat(701) }] })).status, 400);
    assert.equal(calls, 0);
  } finally {
    process.env.VERCEL_ENV = oldEnv;
    process.env.TYPESAFE_API_KEY = oldKey;
    global.fetch = oldFetch;
  }
});

test("missing key and timeout fall back to a clause", async () => {
  const oldEnv = process.env.VERCEL_ENV, oldKey = process.env.TYPESAFE_API_KEY, oldFetch = global.fetch;
  try {
    process.env.VERCEL_ENV = "preview";
    delete process.env.TYPESAFE_API_KEY;
    let result = await (await post()).json();
    assert.equal(result.ranking[0], 2);
    assert.deepEqual(result.emojis, ["👍", "❤️", "👀"]);
    assert.equal(result.suggested, false);
    process.env.TYPESAFE_API_KEY = "synthetic-test-only";
    global.fetch = (async (_url, init) => String(_url).startsWith(fixture.url) ? oldFetch(_url, init) : new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })) as typeof fetch;
    result = await (await post()).json();
    assert.equal(result.ranking[0], 2);
    assert.deepEqual(result.emojis, ["👍", "❤️", "👀"]);
    assert.equal(result.suggested, false);
  } finally {
    process.env.VERCEL_ENV = oldEnv;
    process.env.TYPESAFE_API_KEY = oldKey;
    global.fetch = oldFetch;
  }
});

test("a modest broad Jev lead is focused, while a decisive larger-context answer is respected", async () => {
  const oldEnv = process.env.VERCEL_ENV, oldKey = process.env.TYPESAFE_API_KEY, oldFetch = global.fetch;
  const context = "The small team carefully reviewed the release and considered the feedback before approving the focused staging experiment for everyone.";
  const candidates = tapCandidates(context, context.indexOf("reviewed"));
  const phrase = candidates.findIndex(candidate => candidate.text === "carefully reviewed the release");
  const broad = candidates.findIndex(candidate => candidate.text === context);
  assert.ok(phrase >= 0 && broad >= 0);
  let broadScore = 0.48;
  try {
    process.env.VERCEL_ENV = "preview";
    process.env.TYPESAFE_API_KEY = "synthetic-test-only";
    global.fetch = (async (_url, init) => {
      if (String(_url).startsWith(fixture.url)) return oldFetch(_url, init);
      const payload = JSON.parse(String(init?.body));
      assert.match(payload.questions.span.instructions, /surrounding paragraph/u);
      const criteria = payload.questions.span.criteria as Record<string, { quote: string }>;
      const probabilities = Object.fromEntries(Object.entries(criteria).map(([label, option]) =>
        [label, option.quote === context ? broadScore : option.quote === candidates[phrase].text ? 0.20 : 0.01]));
      return new Response(JSON.stringify({ answers: { span: { type: "choice", probabilities } } }), { status: 200 });
    }) as typeof fetch;
    const request = { context, candidates };
    const focused = await (await post(request)).json();
    assert.equal(focused.ranking[0], phrase);
    broadScore = 0.9;
    const necessary = await (await post(request)).json();
    assert.equal(necessary.ranking[0], broad);
  } finally {
    process.env.VERCEL_ENV = oldEnv;
    process.env.TYPESAFE_API_KEY = oldKey;
    global.fetch = oldFetch;
  }
});
