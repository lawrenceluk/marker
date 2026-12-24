import { createHash } from "node:crypto";
import { storagePrefix } from "./namespace";
import { redis } from "./redis";
import { WAV_HEADER_BYTES, WAV_RATE } from "./wav";

/** A two-minute hold plus two seconds of slack; under Vercel's 4.5 MB request limit. */
export const MAX_AUDIO_BYTES = WAV_HEADER_BYTES + WAV_RATE * 2 * 122;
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
  /** `reason` is a status or error type, never audio or transcript. */
  | { ok: false; reason: string };

/** Our own Worker (workers/transcribe), which runs Whisper on Workers AI. Null where it isn't configured. */
export function transcriber(): { url: string; secret: string } | null {
  const url = process.env.TRANSCRIBE_URL, secret = process.env.TRANSCRIBE_SECRET;
  return url && secret ? { url, secret } : null;
}

/** Sends the audio once and keeps nothing: no storage, no logs, no retry. */
export async function transcribe(audio: Uint8Array<ArrayBuffer>, { url, secret }: { url: string; secret: string }): Promise<Transcription> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "audio/wav" },
      body: audio,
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
