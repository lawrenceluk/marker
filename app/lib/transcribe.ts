import { createHash } from "node:crypto";
import { storagePrefix } from "./namespace";
import { redis } from "./redis";

/** Twice what a two-minute hold takes at the 32 kbps the recorder asks for. */
export const MAX_AUDIO_BYTES = 1_000_000;
/** Speech recognition through Vercel AI Gateway, billed per second of audio. */
export const TRANSCRIPTION_MODEL = "openai/gpt-transcribe";
const GATEWAY = "https://ai-gateway.vercel.sh";
const TIMEOUT_MS = 40_000;
/** Notes are free to create, so a valid note alone must not buy unlimited transcription. */
export const HOURLY_LIMIT = 60;
/** Across everyone. */
export const DAILY_LIMIT = 500;

const LIMIT_SCRIPT = `
local hour = redis.call('INCR', ARGV[1])
if hour == 1 then redis.call('EXPIRE', ARGV[1], 3600) end
if hour > tonumber(ARGV[3]) then return 1 end
local day = redis.call('INCR', ARGV[2])
if day == 1 then redis.call('EXPIRE', ARGV[2], 86400) end
return day > tonumber(ARGV[4]) and 1 or 0
`;

export async function overTranscriptionLimit(client: string): Promise<boolean> {
  const id = createHash("sha256").update(client).digest("hex").slice(0, 32);
  const prefix = `${storagePrefix()}trl:`;
  return Number(await redis.eval<string[], number>(LIMIT_SCRIPT, [], [prefix + id, `${prefix}all`, String(HOURLY_LIMIT), String(DAILY_LIMIT)])) === 1;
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
        "ai-gateway-auth-method": "oidc",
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
