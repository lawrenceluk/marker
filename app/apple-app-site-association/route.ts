export const dynamic = "force-static";

/** Apple Universal Links association for the native Marker iPhone app; also served at /.well-known/apple-app-site-association via rewrite. */
export const APPLE_APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: ["8YU75HJDUV.com.lawluk.marker"],
        components: [
          { "/": "/", "?": { key: "?*" }, comment: "Bearer note links" },
          { "/": "/n/*", comment: "Session note links" },
          { "/": "/c", comment: "Creator folder" },
        ],
      },
    ],
  },
} as const;

export function GET() {
  return new Response(JSON.stringify(APPLE_APP_SITE_ASSOCIATION), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
