import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { denied, isOwner, sameOrigin } from "@/app/lib/access";
import { clientFingerprint } from "@/app/lib/creators";
import {
  CHALLENGE_COOKIE, CHALLENGE_SECONDS, OWNER_COOKIE, SESSION_SECONDS,
  digest, matchesSecret, ownerKey, ownerOrigin, randomSecret, sessionKey, validSecret,
} from "@/app/lib/ownerKeys";
import {
  MAX_PASSWORD_BYTES, PASSWORD_GLOBAL_LIMIT, PASSWORD_IP_LIMIT, PASSWORD_LOCKOUT_SECONDS,
  hashPassword, validatePassword, verifyPassword,
} from "@/app/lib/ownerPassword";
import { redis } from "@/app/lib/redis";
import { applyNoIndexHeaders } from "@/app/lib/robots";

type Credential = { id: string; publicKey: string; counter: number; user: string };
type Ceremony =
  | { kind: "register"; challenge: string; user: string; enrollment: string }
  | { kind: "login"; challenge: string }
  | { kind: "password-set"; challenge: string };

const cookie = { path: "/", httpOnly: true, secure: true, sameSite: "lax" } as const;
const maxBytes = 32 * 1024;

function json(data: unknown, status = 200) {
  const response = NextResponse.json(data, { status });
  applyNoIndexHeaders(response.headers);
  return response;
}

async function optionsResponse(options: { challenge: string }, ceremony: Ceremony) {
  const id = randomSecret();
  await redis.set(ownerKey(`ceremony:${digest(id)}`), JSON.stringify(ceremony), { ex: CHALLENGE_SECONDS });
  const result = json(options);
  result.cookies.set(CHALLENGE_COOKIE, id, { ...cookie, sameSite: "strict", maxAge: CHALLENGE_SECONDS });
  return result;
}

async function currentEpoch() {
  return (await redis.get<string>(ownerKey("epoch"))) ?? "1";
}

async function issueSession(epoch?: string) {
  const session = randomSecret();
  const activeEpoch = epoch ?? await currentEpoch();
  await redis.set(sessionKey(session), activeEpoch, { ex: SESSION_SECONDS });
  const result = json({ ok: true });
  result.cookies.set(OWNER_COOKIE, session, { ...cookie, maxAge: SESSION_SECONDS });
  result.cookies.set(CHALLENGE_COOKIE, "", { ...cookie, maxAge: 0 });
  return result;
}

async function readBody(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return null;
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((size += value.length) > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    action?: string; code?: string; password?: string; currentPassword?: string;
    response?: RegistrationResponseJSON | AuthenticationResponseJSON;
  };
}

const LIMIT = `
  local attempts = redis.call("INCR", KEYS[1])
  if attempts == 1 then redis.call("EXPIRE", KEYS[1], 300) end
  return attempts
`;

// Atomically check per-IP and global limits and reserve an attempt BEFORE scrypt
// so concurrent bursts cannot bypass either lockout.
const RESERVE_ATTEMPT = `
  local window = tonumber(ARGV[1])
  local ipLimit = tonumber(ARGV[2])
  local globalLimit = tonumber(ARGV[3])
  local ip = tonumber(redis.call("GET", KEYS[1]) or "0")
  if ip >= ipLimit then
    return math.max(1, redis.call("TTL", KEYS[1]))
  end
  local global = tonumber(redis.call("GET", KEYS[2]) or "0")
  if global >= globalLimit then
    return math.max(1, redis.call("TTL", KEYS[2]))
  end
  ip = redis.call("INCR", KEYS[1])
  if ip == 1 or ip >= ipLimit then redis.call("EXPIRE", KEYS[1], window) end
  global = redis.call("INCR", KEYS[2])
  if global == 1 or global >= globalLimit then redis.call("EXPIRE", KEYS[2], window) end
  return 0
`;

// Atomically store the new password hash and bump the session epoch, revoking
// all existing sessions (and any in-flight login verified against the old password).
const ROTATE_PASSWORD = `
  local nextEpoch = tonumber(redis.call("GET", KEYS[2]) or "1") + 1
  redis.call("SET", KEYS[1], ARGV[1])
  redis.call("SET", KEYS[2], tostring(nextEpoch))
  return tostring(nextEpoch)
`;

// Even a concurrent assertion must advance from the record it verified. Synced
// passkeys may consistently return zero; GETDEL still makes each challenge single-use.
const ADVANCE = `
  if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
  redis.call("SET", KEYS[1], ARGV[2])
  return 1
`;

async function verifyPasskeyAssertion(
  request: NextRequest,
  expectedKind: "login" | "password-set",
  responseBody: AuthenticationResponseJSON | undefined,
  expectedOrigin: string,
  rpID: string,
  recordKey: string,
) {
  const id = request.cookies.get(CHALLENGE_COOKIE)?.value;
  if (!validSecret(id) || !responseBody) return false;
  const raw = await redis.getdel<string>(ownerKey(`ceremony:${digest(id)}`));
  if (!raw) return false;
  const ceremony = JSON.parse(raw) as Ceremony;
  if (ceremony.kind !== expectedKind) return false;
  const stored = await redis.get<string>(recordKey);
  if (!stored) return false;
  const record = JSON.parse(stored) as Credential;
  if (responseBody.id !== record.id || responseBody.response?.userHandle !== record.user) return false;
  const result = await verifyAuthenticationResponse({
    expectedOrigin, expectedRPID: rpID, expectedChallenge: ceremony.challenge, requireUserVerification: true,
    response: responseBody,
    credential: { id: record.id, counter: record.counter, publicKey: new Uint8Array(Buffer.from(record.publicKey, "base64url")) },
  }).catch(() => null);
  if (!result?.verified) return false;
  const next = JSON.stringify({ ...record, counter: result.authenticationInfo.newCounter });
  return Boolean(await redis.eval(ADVANCE, [recordKey], [stored, next]));
}

async function reservePasswordAttempt(ipFailKey: string, globalFailKey: string) {
  const retryAfter = await redis.eval<number[], number>(
    RESERVE_ATTEMPT, [ipFailKey, globalFailKey],
    [PASSWORD_LOCKOUT_SECONDS, PASSWORD_IP_LIMIT, PASSWORD_GLOBAL_LIMIT],
  );
  if (retryAfter > 0) {
    const response = json({ error: "Too many failed attempts. Try again later." }, 429);
    response.headers.set("Retry-After", String(retryAfter));
    return response;
  }
  return null;
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request) || request.headers.has("x-marker-agent")) return denied();
  const body = await readBody(request).catch(() => null);
  if (!body?.action) return json({ error: "Invalid request" }, 400);
  const { action } = body;
  if (action === "logout") {
    const session = request.cookies.get(OWNER_COOKIE)?.value;
    if (validSecret(session)) await redis.del(sessionKey(session));
    const result = json({ ok: true });
    result.cookies.set(OWNER_COOKIE, "", { ...cookie, maxAge: 0 });
    return result;
  }

  const expectedOrigin = ownerOrigin();
  const rpID = new URL(expectedOrigin).hostname;
  const recordKey = ownerKey("passkey");
  const passwordKey = ownerKey("password");
  const epochKey = ownerKey("epoch");
  const enrollment = process.env.MARKER_ENROLL_SHA256;
  const clientHash = digest(clientFingerprint(request.headers));
  const limitKey = ownerKey(`limit:${clientHash}`);
  const ipFailKey = ownerKey(`pw-fail:ip:${clientHash}`);
  const globalFailKey = ownerKey("pw-fail:global");

  if (action === "password-set-options") {
    if (await redis.eval<number[], number>(LIMIT, [limitKey], []) > 30) {
      return json({ error: "Too many attempts. Try again in five minutes." }, 429);
    }
    if (!await isOwner(request.cookies)) return denied(401);
    const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    return optionsResponse(options, { kind: "password-set", challenge: options.challenge });
  }

  if (action === "password-set") {
    if (await redis.eval<number[], number>(LIMIT, [limitKey], []) > 30) {
      return json({ error: "Too many attempts. Try again in five minutes." }, 429);
    }
    if (!await isOwner(request.cookies)) return denied(401);
    const passwordError = validatePassword(body.password);
    if (passwordError) return json({ error: passwordError }, 400);

    // Require fresh step-up verification: either a single-use user-verified passkey
    // assertion bound to password-set, or the current backup password when replacing one.
    let reauthenticated = false;
    if (body.response) {
      reauthenticated = await verifyPasskeyAssertion(
        request, "password-set", body.response as AuthenticationResponseJSON, expectedOrigin, rpID, recordKey,
      );
    } else if (typeof body.currentPassword === "string" && body.currentPassword.length > 0) {
      const locked = await reservePasswordAttempt(ipFailKey, globalFailKey);
      if (locked) return locked;
      if (Buffer.byteLength(body.currentPassword, "utf8") <= MAX_PASSWORD_BYTES) {
        const stored = await redis.get<string>(passwordKey);
        if (stored && await verifyPassword(body.currentPassword, stored)) {
          reauthenticated = true;
        }
      }
      if (!reauthenticated) return denied(401);
    }
    if (!reauthenticated) return denied();

    const encoded = await hashPassword(body.password!);
    const nextEpoch = String(await redis.eval<string[], string>(ROTATE_PASSWORD, [passwordKey, epochKey], [encoded]));
    const oldSession = request.cookies.get(OWNER_COOKIE)?.value;
    if (validSecret(oldSession)) await redis.del(sessionKey(oldSession));
    await redis.del(ipFailKey, globalFailKey);
    return issueSession(nextEpoch);
  }

  if (action === "password-login") {
    if (typeof body.password !== "string" || body.password.length === 0) {
      return json({ error: "Enter your password." }, 400);
    }
    const locked = await reservePasswordAttempt(ipFailKey, globalFailKey);
    if (locked) return locked;
    if (Buffer.byteLength(body.password, "utf8") > MAX_PASSWORD_BYTES) {
      return denied(401);
    }
    // Capture epoch before scrypt so an in-flight login cannot outlive a concurrent password change.
    const epochBefore = await currentEpoch();
    const stored = await redis.get<string>(passwordKey);
    const ok = await verifyPassword(body.password, stored);
    if (!ok) return denied(401);
    await redis.del(ipFailKey, globalFailKey);
    return issueSession(epochBefore);
  }

  if (action === "register-options" || action === "login-options") {
    if (await redis.eval<number[], number>(LIMIT, [limitKey], []) > 30) {
      return json({ error: "Too many attempts. Try again in five minutes." }, 429);
    }
    if (action === "register-options") {
      if (!enrollment || !matchesSecret(body.code, enrollment) || await redis.exists(recordKey)) return denied();
      const options = await generateRegistrationOptions({
        rpName: "Marker", rpID, userName: "Marker owner",
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        attestationType: "none",
      });
      return optionsResponse(options, { kind: "register", challenge: options.challenge, user: options.user.id, enrollment });
    }
    // Discoverable credentials avoid publishing the owner's credential ID.
    const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    return optionsResponse(options, { kind: "login", challenge: options.challenge });
  }

  if (action === "register") {
    const id = request.cookies.get(CHALLENGE_COOKIE)?.value;
    if (!validSecret(id) || !body.response) return denied();
    const raw = await redis.getdel<string>(ownerKey(`ceremony:${digest(id)}`));
    if (!raw) return denied();
    const ceremony = JSON.parse(raw) as Ceremony;
    if (ceremony.kind !== "register" || !enrollment || ceremony.enrollment !== enrollment) return denied();
    const result = await verifyRegistrationResponse({
      expectedOrigin, expectedRPID: rpID, expectedChallenge: ceremony.challenge, requireUserVerification: true,
      response: body.response as RegistrationResponseJSON,
    }).catch(() => null);
    if (!result?.verified) return denied();
    const { id: credId, counter, publicKey } = result.registrationInfo.credential;
    const record: Credential = { id: credId, counter, publicKey: Buffer.from(publicKey).toString("base64url"), user: ceremony.user };
    if (!await redis.set(recordKey, JSON.stringify(record), { nx: true })) return denied();
    return issueSession();
  }

  if (action === "login") {
    if (!await verifyPasskeyAssertion(request, "login", body.response as AuthenticationResponseJSON | undefined, expectedOrigin, rpID, recordKey)) {
      return denied();
    }
    return issueSession();
  }
  return denied();
}
