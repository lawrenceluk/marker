import { browserTestPassword, seedRoles } from "./access";
import { ownerKey } from "../../app/lib/ownerKeys";
import { hashPassword } from "../../app/lib/ownerPassword";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { request as proxyRequest } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRedisRest } from "./redis-rest";
import { R2_TEST_ENV, startR2Mock } from "./r2-mock";
import { startTranscriberMock } from "./transcriber-mock";

// HTTPS matches production's Secure cookies, including WebKit's strict handling.
const certDir = mkdtempSync(join(tmpdir(), "marker-tls-"));
const keyPath = join(certDir, "key.pem"),
  certPath = join(certDir, "cert.pem");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
  ],
  { stdio: "ignore" },
);
const fixture = await startRedisRest(17380);
process.env.VERCEL_ENV = "preview";
process.env.MARKER_ORIGIN = "https://127.0.0.1:17382";
await seedRoles(fixture);
await fixture.client.set(ownerKey("password"), await hashPassword(browserTestPassword));
// Served through the HTTPS proxy below, as presigned URLs must be same-scheme for the page.
const r2 = await startR2Mock({ port: 17383, basePath: "/__r2", cors: true });
const transcriber = await startTranscriberMock(17384);
const app = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "--port", "17381"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      VERCEL_ENV: "preview",
      KV_REST_API_URL: fixture.url,
      KV_REST_API_TOKEN: "synthetic-test-only",
      NEXT_TELEMETRY_DISABLED: "1",
      ...R2_TEST_ENV,
      R2_ENDPOINT: "https://127.0.0.1:17382/__r2",
      // The proxy's certificate is self-signed; only server-side R2 calls (deletes, base64 puts) need this.
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      TRANSCRIBE_URL: transcriber.url,
      TRANSCRIBE_SECRET: "synthetic-test-only",
      CRON_SECRET: "browser-test-cron-secret",
      EMBED_PARENT_ORIGINS: "https://127.0.0.1:17382",
    },
  },
);
const proxy = createServer(
  { key: readFileSync(keyPath), cert: readFileSync(certPath) },
  (request, response) => {
    const upstream = proxyRequest(
      {
        hostname: "127.0.0.1",
        port: request.url?.startsWith("/__r2/") ? r2.port : 17381,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, "x-forwarded-proto": "https" },
      },
      (result) => {
        response.writeHead(result.statusCode!, result.headers);
        result.pipe(response);
      },
    );
    upstream.on("error", () => {
      response.statusCode = 503;
      response.end();
    });
    request.pipe(upstream);
  },
);
proxy.listen(17382, "127.0.0.1");
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  proxy.closeAllConnections();
  proxy.close();
  app.kill();
  await fixture.close();
  await r2.close();
  await transcriber.close();
  rmSync(certDir, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
app.on("exit", close);
