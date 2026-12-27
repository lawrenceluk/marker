import { requireAccess } from "@/app/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { clientFingerprint } from "@/app/lib/creators";
import { requireNoteKey } from "@/app/lib/noteApi";
import { readNote } from "@/app/lib/notes";
import { applyNoIndexHeaders } from "@/app/lib/robots";
import { MAX_AUDIO_BYTES, overTranscriptionLimit, transcribe, transcriber } from "@/app/lib/transcribe";
import { isVoiceWav } from "@/app/lib/wav";

export const maxDuration = 60;

function json(value: unknown, status = 200) {
  const response = NextResponse.json(value, { status });
  applyNoIndexHeaders(response.headers);
  response.headers.set("Cache-Control", "no-store, private");
  return response;
}

async function boundedAudio(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length")) > MAX_AUDIO_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_AUDIO_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** A WAV from encodeWav in, `{text}` out. Same note authorization as comments. The audio is never stored. */
export async function POST(request: NextRequest) {
  const auth = await requireAccess(request);
  if (auth instanceof Response) return auth;
  const resolved = requireNoteKey(request, null);
  if (!resolved.ok) return json(resolved.body, resolved.status);
  const audio = await boundedAudio(request);
  if (!audio) return json({ error: "Recording is too long" }, 413);
  if (!isVoiceWav(audio)) return json({ error: "Send a 16 kHz mono 16-bit WAV recording" }, 415);
  if (!(await readNote(resolved.key, true))) return json({ error: "Note not found" }, 404);
  const service = transcriber();
  if (!service) return json({ error: "Voice comments aren't available here" }, 503);
  if (await overTranscriptionLimit(clientFingerprint(request.headers)))
    return json({ error: "Too many voice comments. Try again later." }, 429);
  const result = await transcribe(audio, service);
  if (!result.ok) {
    console.error("Transcription failed:", result.reason);
    return json({ error: "Couldn't transcribe that. Try again.", reason: result.reason }, 502);
  }
  return json({ text: result.text });
}
