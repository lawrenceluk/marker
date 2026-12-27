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
