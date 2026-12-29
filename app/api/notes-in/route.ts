import { NextRequest, NextResponse } from "next/server";
import { requireAccess } from "@/app/lib/access";
import { requireNoteKey } from "@/app/lib/noteApi";
import { readNote } from "@/app/lib/notes";
import { listNotesInEvents, recordNotesIn } from "@/app/lib/notesIn";
import { applyNoIndexHeaders } from "@/app/lib/robots";

function json(data: unknown, status = 200) {
  const response = NextResponse.json(data, { status });
  applyNoIndexHeaders(response.headers);
  response.headers.set("Cache-Control", "no-store, private");
  return response;
}

/**
 * List recent "Notes are in" events (owner or agent with `comments` scope).
 * Raw bearer note keys are never stored or returned.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAccess(request, "comments");
  if (auth instanceof Response) return auth;

  const limitParam = request.nextUrl.searchParams.get("limit");
  const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 50;
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;
  const events = await listNotesInEvents(limit);
  return json({ events });
}

/**
 * Record a "Notes are in" signal for the resolved note at its current revision.
 * Idempotent per (note, rev): a second tap on the same rev returns 200 with already_sent: true.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAccess(request, "comments");
  if (auth instanceof Response) return auth;

  let body: Record<string, unknown> = {};
  try {
    const raw = await request.text();
    if (raw.trim().length > 0) {
      if (Buffer.byteLength(raw) > 16 * 1024) {
        return json({ error: "Request too large" }, 413);
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "Invalid JSON body" }, 400);
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const resolved = requireNoteKey(request, body.key);
  if (!resolved.ok) return json(resolved.body, resolved.status);

  const note = await readNote(resolved.key, true);
  if (!note) return json({ error: "Note not found" }, 404);

  const { alreadySent, event } = await recordNotesIn(resolved.key, note, auth.kind);
  return json(
    {
      ok: true,
      already_sent: alreadySent,
      event,
    },
    alreadySent ? 200 : 201,
  );
}
