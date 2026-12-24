/**
 * WAV in, `{text}` out, for Marker's /api/transcribe only. It stores nothing and logs nothing.
 * Marker holds the note authorization and the usage limits; this only proves the caller is Marker.
 */
import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

type Env = {
  TRANSCRIBE_SECRET: string;
  AI: { run(model: string, input: Record<string, unknown>): Promise<{ text?: string }> };
};

const MODEL = "@cf/openai/whisper-large-v3-turbo";
/** Above what Marker accepts (about 3.9 MB for two minutes). */
const MAX_BYTES = 4_500_000;

const fail = (status: number, type: string) => Response.json({ error: { type } }, { status });

function authorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return !!secret && given.length === wanted.length && timingSafeEqual(given, wanted);
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!authorized(request, env.TRANSCRIBE_SECRET)) return fail(401, "unauthorized");
    if (request.method !== "POST") return fail(405, "method_not_allowed");
    const length = Number(request.headers.get("content-length"));
    if (!length) return fail(411, "length_required");
    if (length > MAX_BYTES) return fail(413, "too_large");
    const audio = Buffer.from(await request.arrayBuffer()).toString("base64");
    try {
      // Whisper invents words for silence; the filter drops silence first.
      const { text } = await env.AI.run(MODEL, { audio, vad_filter: true });
      return Response.json({ text: text ?? "" }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return fail(502, "model_failed");
    }
  },
};

export default worker;
