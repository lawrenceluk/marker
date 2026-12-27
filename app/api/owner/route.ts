import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { denied, sameOrigin } from "@/app/lib/access";
import { clientFingerprint } from "@/app/lib/creators";
import {
  CHALLENGE_COOKIE, CHALLENGE_SECONDS, OWNER_COOKIE, SESSION_SECONDS,
  digest, matchesSecret, ownerKey, ownerOrigin, randomSecret, sessionKey, validSecret,
} from "@/app/lib/ownerKeys";
import { redis } from "@/app/lib/redis";
import { applyNoIndexHeaders } from "@/app/lib/robots";

type Credential = { id: string; publicKey: string; counter: number; user: string };
type Ceremony =
  | { kind: "register"; challenge: string; user: string; enrollment: string }
  | { kind: "login"; challenge: string };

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

async function issueSession() {
  const session = randomSecret();
  await redis.set(sessionKey(session), "1", { ex: SESSION_SECONDS });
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
    action?: string; code?: string; response?: RegistrationResponseJSON | AuthenticationResponseJSON;
  };
}

const LIMIT = `
  local attempts = redis.call("INCR", KEYS[1])
  if attempts == 1 then redis.call("EXPIRE", KEYS[1], 300) end
  return attempts
`;

// Even a concurrent assertion must advance from the record it verified. Synced
// passkeys may consistently return zero; GETDEL still makes each challenge single-use.
const ADVANCE = `
  if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
  redis.call("SET", KEYS[1], ARGV[2])
  return 1
`;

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
  const enrollment = process.env.MARKER_ENROLL_SHA256;
  if (action === "register-options" || action === "login-options") {
    const limitKey = ownerKey(`limit:${digest(clientFingerprint(request.headers))}`);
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

  const id = request.cookies.get(CHALLENGE_COOKIE)?.value;
  if (!validSecret(id) || !body.response) return denied();
  const raw = await redis.getdel<string>(ownerKey(`ceremony:${digest(id)}`));
  if (!raw) return denied();
  const ceremony = JSON.parse(raw) as Ceremony;
  const checks = { expectedOrigin, expectedRPID: rpID, expectedChallenge: ceremony.challenge, requireUserVerification: true };
  if (action === "register" && ceremony.kind === "register") {
    if (!enrollment || ceremony.enrollment !== enrollment) return denied();
    const result = await verifyRegistrationResponse({
      ...checks, response: body.response as RegistrationResponseJSON,
    }).catch(() => null);
    if (!result?.verified) return denied();
    const { id, counter, publicKey } = result.registrationInfo.credential;
    const record: Credential = { id, counter, publicKey: Buffer.from(publicKey).toString("base64url"), user: ceremony.user };
    if (!await redis.set(recordKey, JSON.stringify(record), { nx: true })) return denied();
    return issueSession();
  }

  if (action === "login" && ceremony.kind === "login") {
    const stored = await redis.get<string>(recordKey);
    if (!stored) return denied();
    const record = JSON.parse(stored) as Credential;
    const response = body.response as AuthenticationResponseJSON;
    if (response.id !== record.id || response.response?.userHandle !== record.user) return denied();
    const result = await verifyAuthenticationResponse({
      ...checks, response,
      credential: { id: record.id, counter: record.counter, publicKey: new Uint8Array(Buffer.from(record.publicKey, "base64url")) },
    }).catch(() => null);
    if (!result?.verified) return denied();
    const next = JSON.stringify({ ...record, counter: result.authenticationInfo.newCounter });
    if (!await redis.eval(ADVANCE, [recordKey], [stored, next])) return denied();
    return issueSession();
  }
  return denied();
}
