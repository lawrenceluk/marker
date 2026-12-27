import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import {
  CHALLENGE_COOKIE, OWNER_COOKIE, SESSION_SECONDS, digest, ownerKey, ownerOrigin, randomSecret, sessionKey,
} from "../app/lib/ownerKeys";
import { startRedisRest } from "./helpers/redis-rest";

let fixture: Awaited<ReturnType<typeof startRedisRest>>;
let POST: typeof import("../app/api/owner/route").POST;
const origin = "https://marker.test";
const code = randomSecret();

before(async () => {
  fixture = await startRedisRest();
  Object.assign(process.env, {
    KV_REST_API_URL: fixture.url, KV_REST_API_TOKEN: "synthetic", VERCEL_ENV: "preview",
    VERCEL_URL: "marker.test", MARKER_ENROLL_SHA256: digest(code),
  });
  ({ POST } = await import("../app/api/owner/route"));
});
after(async () => { await fixture.close(); });

function call(action: string, data: Record<string, unknown> = {}, cookie?: string, headers: Record<string, string> = {}) {
  return POST(new NextRequest(`${origin}/api/owner`, {
    method: "POST", headers: { origin, "content-type": "application/json", ...(cookie && { cookie }), ...headers },
    body: JSON.stringify({ action, ...data }),
  }));
}

async function options(register = false) {
  const result = register ? await call("register-options", { code }) : await call("login-options");
  assert.equal(result.status, 200);
  const challenge = result.cookies.get(CHALLENGE_COOKIE);
  assert.ok(challenge?.httpOnly && challenge.secure && challenge.sameSite === "strict");
  assert.match(result.headers.get("cache-control")!, /no-store/);
  return { input: await result.json(), cookie: `${CHALLENGE_COOKIE}=${challenge.value}` };
}

// Disposable WebAuthn test authenticator. Real CBOR attestation, ES256 assertions
// and user verification flags go through the same verifier used by the route.
const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64url");
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest();

function authenticator() {
  const credential = randomBytes(32);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")],
  ]));
  const common = { id: b64(credential), rawId: b64(credential), type: "public-key", clientExtensionResults: {} };
  function data(type: string, challenge: string, flags: number, counter: number, site = origin) {
    const client = Buffer.from(JSON.stringify({ type, challenge, origin: site, crossOrigin: false }));
    const auth = Buffer.concat([hash("marker.test"), Buffer.from([flags, 0, 0, 0, counter])]);
    return { auth, client };
  }
  return {
    register(challenge: string, uv = true) {
      const { client, auth } = data("webauthn.create", challenge, uv ? 0x45 : 0x41, 0);
      const authData = Buffer.concat([auth, Buffer.alloc(16), Buffer.from([0, credential.length]), credential, cose]);
      const attestationObject = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, string>>([
        ["fmt", "none"], ["attStmt", new Map()], ["authData", authData],
      ]));
      return { ...common, response: { clientDataJSON: b64(client), attestationObject: b64(attestationObject) } };
    },
    login(challenge: string, userHandle: string, counter = 0, uv = true, site = origin) {
      const { client, auth } = data("webauthn.get", challenge, uv ? 0x05 : 0x01, counter, site);
      const signature = sign("sha256", Buffer.concat([auth, hash(client)]), privateKey);
      return { ...common, response: { userHandle, signature: b64(signature), authenticatorData: b64(auth), clientDataJSON: b64(client) } };
    },
  };
}

test("enrollment requires the one-time code, correct origin and user verification", async () => {
  delete process.env.MARKER_ENROLL_SHA256;
  assert.equal((await call("register-options", { code })).status, 403);
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  assert.equal((await call("register-options", { code: randomSecret() })).status, 403);
  assert.equal((await call("register-options", { code }, undefined, { origin: "https://other.test" })).status, 403);
  assert.equal((await call("login-options", {}, undefined, { "x-marker-agent": randomSecret() })).status, 403);
  assert.equal((await call("register", { response: {} })).status, 403);
  assert.equal((await call("login-options", { extra: "x".repeat(33_000) })).status, 400);
  const { input, cookie } = await options(true);
  assert.equal(input.rp.id, "marker.test");
  assert.equal(input.authenticatorSelection.residentKey, "required");
  assert.equal(input.authenticatorSelection.userVerification, "required");
  const response = authenticator().register(input.challenge, false);
  assert.equal((await call("register", { response }, cookie)).status, 403);
  assert.equal(await fixture.client.exists(ownerKey("passkey")), 0);
});

test("registration, synchronized sign-in, single-use ceremonies, session isolation and logout", async () => {
  const device = authenticator();
  const registration = await options(true);
  const concurrent = await options(true);
  const response = device.register(registration.input.challenge);
  const result = await call("register", { response }, registration.cookie);
  assert.equal(result.status, 200);
  assert.equal((await call("register", { response }, registration.cookie)).status, 403);
  assert.equal((await call("register", { response: authenticator().register(concurrent.input.challenge) }, concurrent.cookie)).status, 403);
  assert.equal((await call("register-options", { code })).status, 403);
  delete process.env.MARKER_ENROLL_SHA256;
  const first = result.cookies.get(OWNER_COOKIE);
  assert.ok(first?.httpOnly && first.secure && first.sameSite === "lax" && first.path === "/");
  assert.equal(first.maxAge, SESSION_SECONDS);
  const originalKey = sessionKey(first.value);
  assert.ok((await fixture.client.ttl(originalKey)) > SESSION_SECONDS - 60);
  assert.ok(!originalKey.includes(first.value));
  const user = registration.input.user.id;

  async function login(counter = 0, uv = true, site = origin, handle = user) {
    const { input, cookie } = await options();
    assert.equal(input.allowCredentials?.length ?? 0, 0);
    assert.equal(input.userVerification, "required");
    const response = device.login(input.challenge, handle, counter, uv, site);
    return { response, cookie, result: await call("login", { response }, cookie) };
  }
  assert.equal((await login(0, false)).result.status, 403);
  assert.equal((await login(0, true, "https://other.test")).result.status, 403);
  assert.equal((await login(0, true, origin, randomSecret())).result.status, 403);
  const second = await login();
  assert.equal(second.result.status, 200);
  assert.equal((await call("login", { response: second.response }, second.cookie)).status, 403);
  assert.equal((await login()).result.status, 200, "synced passkeys can report zero");
  assert.equal((await login(2)).result.status, 200);
  assert.equal((await login(1)).result.status, 403);
  const secondSession = second.result.cookies.get(OWNER_COOKIE)!.value;
  assert.ok(secondSession !== first.value);
  const out = await call("logout", {}, `${OWNER_COOKIE}=${first.value}`);
  assert.equal(out.status, 200);
  assert.equal(out.cookies.get(OWNER_COOKIE)?.maxAge, 0);
  assert.equal(await fixture.client.exists(originalKey), 0);
  assert.equal(await fixture.client.exists(sessionKey(secondSession)), 1);
  process.env.MARKER_OWNER_GENERATION = "recovered";
  assert.equal(await fixture.client.exists(sessionKey(secondSession)), 0);
  assert.equal(await fixture.client.exists(ownerKey("passkey")), 0);
  delete process.env.MARKER_OWNER_GENERATION;
  process.env.VERCEL_ENV = "production";
  assert.equal(ownerOrigin(), "https://marker.luk.xyz");
  assert.equal(await fixture.client.exists(sessionKey(secondSession)), 0);
  process.env.VERCEL_ENV = "preview";
});

test("bounded challenge issuance per client", async () => {
  const headers = { "x-forwarded-for": "192.0.2.10" };
  for (let i = 0; i < 30; i++) assert.equal((await call("login-options", {}, undefined, headers)).status, 200);
  assert.equal((await call("login-options", {}, undefined, headers)).status, 429);
});

async function registerOwnerSession() {
  const device = authenticator();
  const reg = await options(true);
  const regResult = await call("register", { response: device.register(reg.input.challenge) }, reg.cookie);
  assert.equal(regResult.status, 200);
  return regResult.cookies.get(OWNER_COOKIE)!.value;
}

test("backup password setup requires an active owner session and enforces hardening", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-setup-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw1 = "correct-horse-battery-1";
    const pw2 = "correct-horse-battery-2";

    // Unauthenticated, setup code alone, share-link/creator/agent holders, CSRF all refused
    assert.equal((await call("password-set", { password: pw1 })).status, 401);
    assert.equal((await call("password-set", { password: pw1, code })).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, "marker-note=some-note-key")).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { authorization: `Bearer ${randomSecret()}` })).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { "x-marker-agent": randomSecret() })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { "sec-fetch-site": "cross-site" })).status, 403);

    const session = await registerOwnerSession();
    delete process.env.MARKER_ENROLL_SHA256;

    // Cross-origin and cross-site requests refused even with a valid owner session
    assert.equal((await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`, { "sec-fetch-site": "cross-site" })).status, 403);

    // Minimum length of 12 enforced
    assert.equal((await call("password-set", { password: "short123456" }, `${OWNER_COOKIE}=${session}`)).status, 400);
    assert.equal((await call("password-set", { password: "" }, `${OWNER_COOKIE}=${session}`)).status, 400);

    // Signed-in owner sets backup password; session rotates and scrypt hash is stored
    const first = await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`);
    assert.equal(first.status, 200);
    const firstCookie = first.cookies.get(OWNER_COOKIE);
    assert.ok(firstCookie?.httpOnly && firstCookie.secure && firstCookie.sameSite === "lax" && firstCookie.path === "/");
    assert.equal(firstCookie.maxAge, SESSION_SECONDS);
    assert.ok(firstCookie.value !== session);
    assert.equal(await fixture.client.exists(sessionKey(session)), 0);
    assert.ok((await fixture.client.ttl(sessionKey(firstCookie.value))) > SESSION_SECONDS - 60);

    // Stored record is a slow scrypt hash with salt, never plaintext
    const stored = await fixture.client.get(ownerKey("password"));
    assert.ok(stored && !stored.includes(pw1));
    const parsed = JSON.parse(stored);
    assert.equal(parsed.alg, "scrypt");
    assert.ok(typeof parsed.salt === "string" && parsed.salt.length >= 16);
    assert.ok(typeof parsed.hash === "string" && parsed.hash.length >= 32);

    // Signed-in owner CAN change the password; old session is rotated and old password stops working
    const change = await call("password-set", { password: pw2 }, `${OWNER_COOKIE}=${firstCookie.value}`);
    assert.equal(change.status, 200);
    const rotatedCookie = change.cookies.get(OWNER_COOKIE);
    assert.ok(rotatedCookie && rotatedCookie.value !== firstCookie.value);
    assert.equal(await fixture.client.exists(sessionKey(firstCookie.value)), 0);
    assert.equal(await fixture.client.exists(sessionKey(rotatedCookie.value)), 1);

    assert.equal((await call("password-login", { password: pw1 }, undefined, { "x-forwarded-for": "198.51.100.2" })).status, 401);
    assert.equal((await call("password-login", { password: pw2 }, undefined, { "x-forwarded-for": "198.51.100.2" })).status, 200);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});

test("password login defends against CSRF, session fixation, wrong password, and respects generation recovery", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-login-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw = "windows-pc-backup-passphrase";
    // No password configured yet -> 401
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "198.51.100.4" })).status, 401);

    const session = await registerOwnerSession();
    assert.equal((await call("password-set", { password: pw }, `${OWNER_COOKIE}=${session}`)).status, 200);

    // CSRF and agent header rejections even with valid password
    assert.equal((await call("password-login", { password: pw }, undefined, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-login", { password: pw }, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-marker-agent": randomSecret() })).status, 403);

    // Wrong password -> 401, no cookie
    const bad = await call("password-login", { password: "wrong-password-12345" }, undefined, { "x-forwarded-for": "198.51.100.5" });
    assert.equal(bad.status, 401);
    assert.equal(bad.cookies.get(OWNER_COOKIE), undefined);

    // Session fixation defense: planted cookie is ignored and replaced with a fresh session
    const planted = randomSecret();
    const good = await call("password-login", { password: pw }, `${OWNER_COOKIE}=${planted}`, { "x-forwarded-for": "198.51.100.5" });
    assert.equal(good.status, 200);
    const issued = good.cookies.get(OWNER_COOKIE);
    assert.ok(issued && issued.value !== planted);
    assert.equal(await fixture.client.exists(sessionKey(planted)), 0);
    assert.equal(await fixture.client.exists(sessionKey(issued.value)), 1);

    // Generation rotation wipes password and session
    process.env.MARKER_OWNER_GENERATION = "pw-login-test-next";
    assert.equal(await fixture.client.exists(sessionKey(issued.value)), 0);
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "198.51.100.6" })).status, 401);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});

test("password login enforces per-IP and global owner lockouts after repeated failures", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-lockout-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw = "lockout-test-passphrase-1";
    const session = await registerOwnerSession();
    assert.equal((await call("password-set", { password: pw }, `${OWNER_COOKIE}=${session}`)).status, 200);

    // Per-IP lockout: 5 failures from one IP -> 6th (even with right password) returns 429
    const ip1 = { "x-forwarded-for": "203.0.113.1" };
    for (let i = 0; i < 5; i++) {
      assert.equal((await call("password-login", { password: "wrong-password-attempt" }, undefined, ip1)).status, 401);
    }
    const lockedIp = await call("password-login", { password: pw }, undefined, ip1);
    assert.equal(lockedIp.status, 429);
    assert.ok(Number(lockedIp.headers.get("retry-after")) > 0);

    // A different IP is not yet locked out and can still sign in
    const ip2 = { "x-forwarded-for": "203.0.113.2" };
    assert.equal((await call("password-login", { password: pw }, undefined, ip2)).status, 200);

    // Global owner lockout across distinct IPs (15 failures -> 16th from fresh IP returns 429)
    for (let i = 0; i < 15; i++) {
      const headers = { "x-forwarded-for": `203.0.113.${10 + i}` };
      assert.equal((await call("password-login", { password: "wrong-distributed-guess" }, undefined, headers)).status, 401);
    }
    const lockedGlobal = await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "203.0.113.99" });
    assert.equal(lockedGlobal.status, 429);
    assert.ok(Number(lockedGlobal.headers.get("retry-after")) > 0);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});
