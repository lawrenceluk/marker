import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import {
  CHALLENGE_COOKIE, OWNER_COOKIE, SESSION_SECONDS, digest, ownerKey, ownerOrigin, randomSecret, sessionKey,
} from "../app/lib/ownerKeys";
import { agentConfig, agentValue } from "./helpers/access";
import { startRedisRest } from "./helpers/redis-rest";

let fixture: Awaited<ReturnType<typeof startRedisRest>>;
let POST: typeof import("../app/api/owner/route").POST;
let isOwner: typeof import("../app/lib/access").isOwner;
const origin = "https://marker.test";
const code = randomSecret();

before(async () => {
  fixture = await startRedisRest();
  Object.assign(process.env, {
    KV_REST_API_URL: fixture.url, KV_REST_API_TOKEN: "synthetic", VERCEL_ENV: "preview",
    VERCEL_URL: "marker.test", MARKER_ENROLL_SHA256: digest(code), MARKER_AGENT_TOKENS: agentConfig,
  });
  ({ POST } = await import("../app/api/owner/route"));
  ({ isOwner } = await import("../app/lib/access"));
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

async function registerOwner() {
  const device = authenticator();
  const reg = await options(true);
  const regResult = await call("register", { response: device.register(reg.input.challenge) }, reg.cookie);
  assert.equal(regResult.status, 200);
  return { device, user: reg.input.user.id as string, session: regResult.cookies.get(OWNER_COOKIE)!.value };
}

async function setPasswordWithPasskey(
  device: ReturnType<typeof authenticator>,
  user: string,
  session: string,
  password: string,
  counter = 0,
  uv = true,
) {
  const opt = await call("password-set-options", {}, `${OWNER_COOKIE}=${session}`);
  assert.equal(opt.status, 200);
  const challengeCookie = opt.cookies.get(CHALLENGE_COOKIE)!.value;
  const input = await opt.json();
  const response = device.login(input.challenge, user, counter, uv);
  const cookie = `${OWNER_COOKIE}=${session}; ${CHALLENGE_COOKIE}=${challengeCookie}`;
  const res = await call("password-set", { password, response }, cookie);
  return { res, response, challengeCookie };
}

async function sessionIsValid(session: string) {
  return isOwner({ get: (name) => name === OWNER_COOKIE ? { value: session } : undefined });
}

test("backup password setup requires active session + step-up auth, revokes other sessions, and enforces hardening", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-setup-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw1 = "caf\u00e9-horse-battery-1";
    const pw1Nfd = "cafe\u0301-horse-battery-1";
    const pw2 = "correct-horse-battery-2";

    // Unauthenticated, setup code alone, share-link/creator/valid full-scope agent, missing/wrong origin, cross-site all refused
    assert.equal((await call("password-set-options", {})).status, 401);
    assert.equal((await call("password-set", { password: pw1 })).status, 401);
    assert.equal((await call("password-set", { password: pw1, code })).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, "marker-note=some-note-key")).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { authorization: `Bearer ${randomSecret()}` })).status, 401);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { "x-marker-agent": agentValue })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
    const missingOrigin = await POST(new NextRequest(`${origin}/api/owner`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "password-set", password: pw1 }),
    }));
    assert.equal(missingOrigin.status, 403);

    const { device, user, session } = await registerOwner();
    delete process.env.MARKER_ENROLL_SHA256;

    // Create a second active owner session (simulating another device or stolen cookie)
    const loginOpt = await options();
    const otherLogin = await call("login", { response: device.login(loginOpt.input.challenge, user) }, loginOpt.cookie);
    assert.equal(otherLogin.status, 200);
    const otherSession = otherLogin.cookies.get(OWNER_COOKIE)!.value;
    assert.equal(await sessionIsValid(otherSession), true);

    // M2: Session alone (without fresh passkey assertion or current password) is REFUSED
    assert.equal((await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`)).status, 403);
    // A login ceremony cannot be reused for password-set
    const wrongCeremony = await options();
    const wrongResp = device.login(wrongCeremony.input.challenge, user);
    assert.equal((await call("password-set", { password: pw1, response: wrongResp }, `${OWNER_COOKIE}=${session}; ${wrongCeremony.cookie}`)).status, 403);
    // Passkey assertion without user verification is refused
    assert.equal((await setPasswordWithPasskey(device, user, session, pw1, 0, false)).res.status, 403);

    // Cross-origin and cross-site requests refused even with a valid owner session
    assert.equal((await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-set", { password: pw1 }, `${OWNER_COOKIE}=${session}`, { "sec-fetch-site": "cross-site" })).status, 403);

    // Minimum length of 8 enforced (7 rejected, 8 accepted)
    assert.equal((await call("password-set", { password: "short12" }, `${OWNER_COOKIE}=${session}`)).status, 400);
    assert.equal((await call("password-set", { password: "" }, `${OWNER_COOKIE}=${session}`)).status, 400);

    // Signed-in owner sets backup password with fresh user-verified passkey assertion
    const first = await setPasswordWithPasskey(device, user, session, pw1);
    assert.equal(first.res.status, 200);
    const firstCookie = first.res.cookies.get(OWNER_COOKIE);
    assert.ok(firstCookie?.httpOnly && firstCookie.secure && firstCookie.sameSite === "lax" && firstCookie.path === "/");
    // Single-use ceremony: replay is refused even with the new valid session
    assert.equal((await call("password-set", { password: pw2, response: first.response }, `${OWNER_COOKIE}=${firstCookie.value}; ${CHALLENGE_COOKIE}=${first.challengeCookie}`)).status, 403);
    assert.equal(firstCookie.maxAge, SESSION_SECONDS);
    assert.ok(firstCookie.value !== session);
    assert.equal(await sessionIsValid(session), false);
    assert.equal(await sessionIsValid(otherSession), false, "all other owner sessions are revoked on password set");
    assert.equal(await sessionIsValid(firstCookie.value), true);
    assert.ok((await fixture.client.ttl(sessionKey(firstCookie.value))) > SESSION_SECONDS - 60);

    // Stored record is OWASP-grade scrypt hash with salt, never plaintext
    const stored = await fixture.client.get(ownerKey("password"));
    assert.ok(stored && !stored.includes(pw1));
    const parsed = JSON.parse(stored);
    assert.equal(parsed.alg, "scrypt");
    assert.equal(parsed.n, 32768);
    assert.equal(parsed.r, 8);
    assert.equal(parsed.p, 3);
    assert.ok(typeof parsed.salt === "string" && parsed.salt.length >= 16);
    assert.ok(typeof parsed.hash === "string" && parsed.hash.length >= 32);

    // Unicode NFC normalization works across macOS (NFD) and Windows (NFC)
    const nfdLogin = await call("password-login", { password: pw1Nfd }, undefined, { "x-forwarded-for": "198.51.100.2" });
    assert.equal(nfdLogin.status, 200);
    const windowsSession = nfdLogin.cookies.get(OWNER_COOKIE)!.value;

    // Wrong currentPassword is rejected with 401
    assert.equal((await call("password-set", { password: pw2, currentPassword: "wrong-current-pass" }, `${OWNER_COOKIE}=${firstCookie.value}`)).status, 401);

    // Signed-in owner CAN change password to an 8-character password using currentPassword; revokes other sessions and invalidates old password
    const pw8 = "eightchr";
    const change = await call("password-set", { password: pw8, currentPassword: pw1 }, `${OWNER_COOKIE}=${firstCookie.value}`);
    assert.equal(change.status, 200);
    const rotatedCookie = change.cookies.get(OWNER_COOKIE)!;
    assert.equal(await sessionIsValid(firstCookie.value), false);
    assert.equal(await sessionIsValid(windowsSession), false, "changing password revokes all other sessions");
    assert.equal(await sessionIsValid(rotatedCookie.value), true);

    assert.equal((await call("password-login", { password: pw1 }, undefined, { "x-forwarded-for": "198.51.100.2" })).status, 401);
    assert.equal((await call("password-login", { password: pw8 }, undefined, { "x-forwarded-for": "198.51.100.2" })).status, 200);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});

test("password login defends against CSRF, oversized input, session fixation, wrong password, and respects generation recovery", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-login-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw = "windows-pc-backup-passphrase";
    // No password configured yet -> 401
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "198.51.100.4" })).status, 401);

    const { device, user, session } = await registerOwner();
    assert.equal((await setPasswordWithPasskey(device, user, session, pw)).res.status, 200);

    // CSRF, missing origin, and valid full-scope agent header rejections even with valid password
    assert.equal((await call("password-login", { password: pw }, undefined, { origin: "https://evil.test" })).status, 403);
    assert.equal((await call("password-login", { password: pw }, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-marker-agent": agentValue })).status, 403);
    const noOrigin = await POST(new NextRequest(`${origin}/api/owner`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "password-login", password: pw }),
    }));
    assert.equal(noOrigin.status, 403);

    // Oversized password (> 1024 bytes) -> 401
    assert.equal((await call("password-login", { password: "a".repeat(1025) }, undefined, { "x-forwarded-for": "198.51.100.5" })).status, 401);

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
    assert.equal(await sessionIsValid(planted), false);
    assert.equal(await sessionIsValid(issued.value), true);

    // Generation rotation wipes password, sessions, and failure counters
    process.env.MARKER_OWNER_GENERATION = "pw-login-test-next";
    assert.equal(await sessionIsValid(issued.value), false);
    assert.equal((await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "198.51.100.6" })).status, 401);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});

test("password login enforces per-IP and global lockouts under both sequential and parallel bursts", async () => {
  process.env.MARKER_OWNER_GENERATION = "pw-lockout-test";
  process.env.MARKER_ENROLL_SHA256 = digest(code);
  try {
    const pw = "lockout-test-passphrase-1";
    const { device, user, session } = await registerOwner();
    assert.equal((await setPasswordWithPasskey(device, user, session, pw)).res.status, 200);

    // M1 regression: parallel burst of 12 simultaneous guesses from one IP -> at most 5 reach verification (401), rest 429
    const ip1 = { "x-forwarded-for": "203.0.113.1" };
    const ipBurst = await Promise.all(
      Array.from({ length: 12 }, () => call("password-login", { password: "wrong-parallel-attempt" }, undefined, ip1)),
    );
    assert.equal(ipBurst.filter((r) => r.status === 401).length, 5);
    assert.equal(ipBurst.filter((r) => r.status === 429).length, 7);
    const lockedIp = await call("password-login", { password: pw }, undefined, ip1);
    assert.equal(lockedIp.status, 429);
    assert.ok(Number(lockedIp.headers.get("retry-after")) > 0);

    // A different IP is not yet locked out and can still sign in (clearing counters)
    const ip2 = { "x-forwarded-for": "203.0.113.2" };
    assert.equal((await call("password-login", { password: pw }, undefined, ip2)).status, 200);

    // M1 regression: parallel burst of 22 simultaneous guesses from 22 distinct IPs -> at most 15 reach verification (401), rest 429
    const globalBurst = await Promise.all(
      Array.from({ length: 22 }, (_, i) =>
        call("password-login", { password: "wrong-distributed-guess" }, undefined, { "x-forwarded-for": `203.0.113.${10 + i}` }),
      ),
    );
    assert.equal(globalBurst.filter((r) => r.status === 401).length, 15);
    assert.equal(globalBurst.filter((r) => r.status === 429).length, 7);
    const lockedGlobal = await call("password-login", { password: pw }, undefined, { "x-forwarded-for": "203.0.113.99" });
    assert.equal(lockedGlobal.status, 429);
    assert.ok(Number(lockedGlobal.headers.get("retry-after")) > 0);
  } finally {
    delete process.env.MARKER_OWNER_GENERATION;
  }
});
