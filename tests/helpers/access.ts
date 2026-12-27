import { NextRequest } from "next/server";
import { digest, OWNER_COOKIE, ownerOrigin, sessionKey } from "../../app/lib/ownerKeys";
import type { startRedisRest } from "./redis-rest";

// Synthetic fixtures for disposable, local Redis only. Nothing in the app accepts test credentials.
export const ownerValue = "o".repeat(43);
export const passwordBrowserSessions = {
  chromium: "p".repeat(43),
  "iphone-webkit": "q".repeat(43),
} as const;
export const agentValue = "a".repeat(43);
export const allScopes = ["content", "comments", "drafts", "assets", "meta", "expiry"];
export const agentConfig = JSON.stringify([{ name: "fixture", sha256: digest(agentValue), scopes: allScopes }]);

export async function seedRoles(fixture: Awaited<ReturnType<typeof startRedisRest>>) {
  process.env.MARKER_AGENT_TOKENS = agentConfig;
  await fixture.client.set(sessionKey(ownerValue), "1", { EX: 3600 });
}

export function asOwner(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  const headers = new Headers(init?.headers);
  headers.set("cookie", [headers.get("cookie"), `${OWNER_COOKIE}=${ownerValue}`].filter(Boolean).join("; "));
  headers.set("origin", ownerOrigin());
  return new NextRequest(url, { ...init, headers });
}

export function asAgent(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  const headers = new Headers(init?.headers);
  headers.set("x-marker-agent", agentValue);
  return new NextRequest(url, { ...init, headers });
}

/** Keep the old storage round-trip assertions separate from the one session lookup. */
export function storageCommands(commands: string[][]) {
  return commands.filter(([op, key]) => !(op.toUpperCase() === "GET" && key === sessionKey(ownerValue)));
}
