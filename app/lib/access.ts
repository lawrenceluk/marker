import { NextRequest, NextResponse } from "next/server";
import { OWNER_COOKIE, matchesSecret, ownerKey, ownerOrigin, sessionKey, validSecret } from "./ownerKeys";
import { redis } from "./redis";
import { applyNoIndexHeaders } from "./robots";

const scopes = ["content", "comments", "meta", "assets", "drafts", "expiry"] as const;
type Scope = typeof scopes[number];
type Principal = { kind: "owner" } | { kind: "agent"; scopes: Scope[] };
type Cookies = { get(name: string): { value: string } | undefined };

export function denied(status: 401 | 403 = 403) {
  const response = NextResponse.json(
    { error: status === 401 ? "Sign in to Marker to continue" : "Permission denied" },
    { status },
  );
  applyNoIndexHeaders(response.headers);
  return response;
}

export function sameOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return request.headers.get("origin") === ownerOrigin() && (!site || site === "same-origin");
}

export async function isOwner(cookies: Cookies) {
  const session = cookies.get(OWNER_COOKIE)?.value;
  if (!validSecret(session)) return false;
  const [stored, epoch] = await redis.mget<(string | null)[]>(sessionKey(session), ownerKey("epoch"));
  return stored !== null && stored === (epoch ?? "1");
}

// Authorization: Bearer already carries a creator id. Keep that proof independent.
function agent(token: string): Principal | null {
  if (!validSecret(token)) return null;
  try {
    const entries = JSON.parse(process.env.MARKER_AGENT_TOKENS || "[]");
    if (!Array.isArray(entries)) return null;
    const entry = entries.find(item => matchesSecret(token, item?.sha256));
    if (typeof entry?.name !== "string" || !entry.name || !Array.isArray(entry.scopes)
      || !entry.scopes.every((scope: Scope) => scopes.includes(scope))) return null;
    return { kind: "agent", scopes: entry.scopes };
  } catch {
    return null;
  }
}

export async function principal(request: Request): Promise<Principal | null> {
  const token = request.headers.get("x-marker-agent");
  if (token !== null) return agent(token);
  if (!request.headers.has("cookie")) return null;
  const cookies = request instanceof NextRequest ? request.cookies : new NextRequest(request.url, { headers: request.headers }).cookies;
  return await isOwner(cookies) ? { kind: "owner" } : null;
}

export function allows(who: Principal | null, scope: Scope) {
  return who?.kind === "owner" || (who?.kind === "agent" && who.scopes.includes(scope));
}

/** Omitting the scope means owner only. A note binding or folder id never grants a role. */
export async function requireAccess(request: Request, scope?: Scope) {
  const who = await principal(request);
  if (!who) return denied(401);
  if (who.kind === "agent") return scope && allows(who, scope) ? who : denied();
  if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request)) return denied();
  return who;
}
