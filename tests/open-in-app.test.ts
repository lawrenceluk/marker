import test from "node:test";
import assert from "node:assert/strict";
import { buildOpenInAppUrl, canShowOpenInApp } from "../app/lib/openInApp";

test("buildOpenInAppUrl converts canonical marker share URLs to marker://open", () => {
  assert.equal(
    buildOpenInAppUrl("https://marker.luk.xyz/?key=abc%2B123&persist=1"),
    "marker://open?key=abc%2B123",
  );
  assert.equal(buildOpenInAppUrl("https://example.com/?key=abc"), null);
  assert.equal(buildOpenInAppUrl("https://marker.luk.xyz/"), null);
  assert.equal(buildOpenInAppUrl(null), null);
});

test("canShowOpenInApp shows only on Apple mobile/iPadOS browsers outside native app", () => {
  assert.equal(
    canShowOpenInApp({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15" }),
    true,
  );
  assert.equal(
    canShowOpenInApp({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", maxTouchPoints: 5 }),
    true,
  );
  assert.equal(
    canShowOpenInApp({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", maxTouchPoints: 0 }),
    false,
  );
  assert.equal(
    canShowOpenInApp({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0" }),
    false,
  );
  assert.equal(
    canShowOpenInApp({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)", inNativeApp: true }),
    false,
  );
});
