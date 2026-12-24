import { createHash } from "node:crypto";
import { storagePrefix } from "./namespace";
import { redis } from "./redis";

/** 2 MB holds a full two-minute hold at every browser's default bitrate. */
export const MAX_AUDIO_BYTES = 2_000_000;
/** Speech recognition through Vercel AI Gateway, billed per second of audio. */
export const TRANSCRIPTION_MODEL = "openai/gpt-transcribe";
const GATEWAY = "https://ai-gateway.vercel.sh";
const TIMEOUT_MS = 40_000;
/** Notes are free to create, so a valid note alone must not buy unlimited transcription. */
export const HOURLY_LIMIT = 120;

const LIMIT_SCRIPT = `
local n = redis.call('INCR', ARGV[1])
if n == 1 then redis.call('EXPIRE', ARGV[1], 3600) end
return n
`;

export async function overTranscriptionLimit(client: string): Promise<boolean> {
  const id = createHash("sha256").update(client).digest("hex").slice(0, 32);
  const count = await redis.eval<string[], number>(LIMIT_SCRIPT, [], [`${storagePrefix()}trl:${id}`]);
  return Number(count) > HOURLY_LIMIT;
}

export type Transcription =
  | { ok: true; text: string }
  /** `reason` is a provider status or error type, never audio or transcript. */
  | { ok: false; reason: string };

/** Sends the audio once and keeps nothing: no storage, no logs, no retry. */
export async function transcribe(audio: Uint8Array, mediaType: string, token: string): Promise<Transcription> {
  try {
    const response = await fetch(`${process.env.AI_GATEWAY_URL || GATEWAY}/v4/ai/transcription-model`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "ai-gateway-protocol-version": "0.0.1",
        "ai-transcription-model-specification-version": "4",
        "ai-model-id": TRANSCRIPTION_MODEL,
      },
      body: JSON.stringify({ audio: Buffer.from(audio).toString("base64"), mediaType }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const type = data?.error?.type;
      const named = typeof type === "string" && /^[a-z_]{1,60}$/i.test(type) ? ` ${type}` : "";
      return { ok: false, reason: `${response.status}${named}` };
    }
    return typeof data?.text === "string" ? { ok: true, text: data.text.trim() } : { ok: false, reason: "no text" };
  } catch (error) {
    return { ok: false, reason: (error as Error).name === "TimeoutError" ? "timeout" : "unreachable" };
  }
}
