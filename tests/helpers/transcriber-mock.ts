/** Stand-in for the marker-transcribe Worker. POST /next queues the reply; GET /calls lists what arrived. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Reply = { status?: number; text?: string; delay?: number };
type Call = { mediaType?: string; bytes: number };

export async function startTranscriberMock(port = 0) {
  let queue: Reply[] = [];
  let calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/calls") return send(200, calls);
    if (req.url === "/next") { queue = JSON.parse(raw.toString()); calls = []; return send(200, {}); }
    if (req.url !== "/" || req.headers.authorization !== "Bearer synthetic-test-only")
      return send(401, { error: { type: "unauthorized" } });
    calls.push({ mediaType: req.headers["content-type"], bytes: raw.length });
    const reply = queue.shift() ?? { text: "" };
    if (reply.delay) await new Promise(resolve => setTimeout(resolve, reply.delay));
    if (reply.status) return send(reply.status, { error: { type: "rate_limit_exceeded", message: "SECRET DETAIL" } });
    send(200, { text: reply.text });
  });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
