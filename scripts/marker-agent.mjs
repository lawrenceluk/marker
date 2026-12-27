/**
 * Optional Node preload for existing Marker publishers using global fetch.
 * Set MARKER_AGENT_TOKEN_FILE to an absolute, owner-only path. Keep the folder
 * bearer and the per-tab binding intact. Never send this token to an upload URL.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const allowed = new Map([
  ["/api/content", ["GET", "POST"]],
  ["/api/comments", ["GET", "POST"]],
  ["/api/meta", ["PATCH"]],
  ["/api/drafts", ["GET", "POST"]],
  ["/api/assets", ["POST"]],
  ["/api/assets/urls", ["GET"]],
]);

async function readToken(file) {
  if (!file || !isAbsolute(file)) throw Error("Set MARKER_AGENT_TOKEN_FILE to an absolute path");
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > 64 || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid()) {
      throw Error("Marker token must be in an owned mode 0600 file");
    }
    const token = (await fd.readFile("utf8")).trim();
    if (!/^[\w-]{43}$/.test(token)) throw Error("Invalid Marker token file");
    return token;
  } finally {
    await fd.close();
  }
}

const token = await readToken(process.env.MARKER_AGENT_TOKEN_FILE);
const original = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const request = input instanceof Request ? input : undefined;
  const url = new URL(request?.url ?? input);
  const method = (init.method ?? request?.method ?? "GET").toUpperCase();
  if (url.origin !== "https://marker.luk.xyz" || !allowed.get(url.pathname)?.includes(method)) {
    return original(input, init);
  }
  const headers = new Headers(init.headers ?? request?.headers);
  headers.set("X-Marker-Agent", token);
  return original(input, { ...init, headers, redirect: "error" });
};
