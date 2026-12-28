export const dynamic = "force-static";

/** Apple Universal Links and WebCredentials association for the native Marker iPhone app; also served at /.well-known/apple-app-site-association via rewrite. */
export const APPLE_APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: ["8YU75HJDUV.com.lawluk.marker"],
        components: [
          { "/": "/", "?": { key: "?*" }, comment: "Bearer note links" },
        ],
      },
    ],
  },
  webcredentials: {
    apps: ["8YU75HJDUV.com.lawluk.marker"],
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
