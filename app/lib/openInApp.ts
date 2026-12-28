/**
 * Helpers for the web reader's "Open in app" menu item in the top-bar "⋯" menu.
 * Uses the native Marker iPhone/iPad app's `marker://open?key=…` URL scheme so
 * same-origin Safari tabs on marker.luk.xyz can hand off directly to the app.
 */

export function buildOpenInAppUrl(shareUrl: string | null | undefined): string | null {
  if (!shareUrl) return null;
  try {
    const parsed = new URL(shareUrl);
    if (parsed.hostname.toLowerCase() !== "marker.luk.xyz") return null;
    const key = parsed.searchParams.get("key")?.trim();
    if (!key) return null;
    return `marker://open?key=${encodeURIComponent(key)}`;
  } catch {
    return null;
  }
}

export function canShowOpenInApp(options: {
  userAgent: string;
  maxTouchPoints?: number;
  inNativeApp?: boolean;
}): boolean {
  if (options.inNativeApp) return false;
  const ua = options.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS Safari reports a Macintosh UA with touch points > 1.
  if (/Macintosh/i.test(ua) && (options.maxTouchPoints ?? 0) > 1) return true;
  return false;
}
