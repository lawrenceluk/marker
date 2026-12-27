import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { storagePrefix } from "./namespace";

export const OWNER_COOKIE = "__Host-marker-owner";
export const CHALLENGE_COOKIE = "__Host-marker-ceremony";
export const SESSION_SECONDS = 90 * 24 * 60 * 60;
export const CHALLENGE_SECONDS = 5 * 60;

export function randomSecret() {
  return randomBytes(32).toString("base64url");
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function validSecret(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{43}$/.test(value);
}

export function matchesSecret(value: unknown, hash: unknown) {
  return validSecret(value) && typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)
    && timingSafeEqual(Buffer.from(digest(value), "hex"), Buffer.from(hash, "hex"));
}

// Never derive WebAuthn expectations or session namespaces from a request header.
export function ownerOrigin() {
  if (process.env.VERCEL_ENV === "production") return "https://marker.luk.xyz";
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  if (process.env.VERCEL) throw new Error("Missing deployment origin");
  return new URL(process.env.MARKER_ORIGIN || "http://localhost:3000").origin;
}

export function ownerKey(suffix: string) {
  const realm = digest(JSON.stringify([ownerOrigin(), process.env.MARKER_OWNER_GENERATION || "1"]));
  return `${storagePrefix()}owner:${realm}:${suffix}`;
}

export function sessionKey(value: string) {
  return ownerKey(`session:${digest(value)}`);
}
