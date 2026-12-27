/** Preview must never address production keys, including legacy reads and OG. */
export function storagePrefix(
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.VERCEL_ENV !== "preview") return "";
  // Older previews still accept unauthenticated writes. Never share their fixtures.
  return env.VERCEL_URL ? `marker-preview:${env.VERCEL_URL}:` : "marker-commenting-preview-v1:";
}
