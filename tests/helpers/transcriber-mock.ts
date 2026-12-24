/** Stand-in for AI Gateway transcription. POST /next queues the reply; GET /calls lists what arrived. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Reply = { status?: number; text?: string; delay?: number };
type Call = { model?: string; mediaType: string; bytes: number; zeroDataRetention?: boolean };

export async function startTranscriberMock(port = 0) {
  let queue: Reply[] = [];
  let calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/calls") return send(200, calls);
    if (req.url === "/next") { queue = JSON.parse(raw); calls = []; return send(200, {}); }
    if (req.url !== "/v4/ai/transcription-model" || req.headers.authorization !== "Bearer synthetic-test-only")
      return send(401, { error: { type: "authentication_error" } });
    const body = JSON.parse(raw);
    calls.push({ model: req.headers["ai-model-id"] as string, mediaType: body.mediaType, bytes: Buffer.from(body.audio, "base64").length, zeroDataRetention: body.providerOptions?.gateway?.zeroDataRetention });
    const reply = queue.shift() ?? { text: "" };
    if (reply.delay) await new Promise(resolve => setTimeout(resolve, reply.delay));
    if (reply.status) return send(reply.status, { error: { type: "rate_limit_exceeded", message: "SECRET DETAIL" } });
    send(200, { text: reply.text, segments: [], warnings: [] });
  });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
