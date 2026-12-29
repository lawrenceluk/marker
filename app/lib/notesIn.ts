import { createHash } from "node:crypto";
import { storagePrefix } from "./namespace";
import type { Note } from "./notes";
import { previewFromMarkdown } from "./preview";
import { redis } from "./redis";

const MAX_NOTES_IN_EVENTS = 200;
const DEDUPE_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days

export interface NotesInEvent {
  id: string;
  note_id: string;
  title: string;
  rev: number;
  open_comments: number;
  total_comments: number;
  actor: "owner" | "agent";
  created_at: number;
}

export interface RecordNotesInResult {
  alreadySent: boolean;
  event: NotesInEvent;
}

export function notesInEventsKey(): string {
  return `${storagePrefix()}notes_in:events`;
}

export function notesInDedupeKey(noteId: string, rev: number, actor: "owner" | "agent"): string {
  return `${storagePrefix()}notes_in:dedupe:${noteId}:${rev}:${actor}`;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function resolveTitle(content: string): string {
  const title = previewFromMarkdown(content)?.title?.trim();
  return title && title.length > 0 ? title : "Untitled";
}

const RECORD_NOTES_IN_SCRIPT = `
local existing = redis.call('GET', KEYS[1])
if existing then
  return {0, existing}
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
redis.call('LPUSH', KEYS[2], ARGV[1])
redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[3]))
return {1, ARGV[1]}
`;

export async function recordNotesIn(
  key: string,
  note: Pick<Note, "content" | "comments" | "rev" | "storageId">,
  actor: "owner" | "agent",
  now: number = Date.now(),
): Promise<RecordNotesInResult> {
  const keyHash = sha256Hex(key);
  const noteId = note.storageId && note.storageId.trim().length > 0
    ? note.storageId.trim()
    : keyHash.slice(0, 16);
  const openComments = note.comments.filter((thread) => !thread.resolved).length;
  const candidate: NotesInEvent = {
    id: `${noteId}:rev:${note.rev}:${actor}`,
    note_id: noteId,
    title: resolveTitle(note.content),
    rev: note.rev,
    open_comments: openComments,
    total_comments: note.comments.length,
    actor,
    created_at: now,
  };

  const result = await redis.eval<string[], [number | string, string]>(
    RECORD_NOTES_IN_SCRIPT,
    [notesInDedupeKey(noteId, note.rev, actor), notesInEventsKey()],
    [JSON.stringify(candidate), String(DEDUPE_TTL_SECONDS), String(MAX_NOTES_IN_EVENTS - 1)],
  );

  const inserted = Number(Array.isArray(result) ? result[0] : 0) === 1;
  const rawStored = Array.isArray(result) && typeof result[1] === "string" ? result[1] : null;
  if (!inserted && rawStored) {
    try {
      return { alreadySent: true, event: JSON.parse(rawStored) as NotesInEvent };
    } catch {
      return { alreadySent: true, event: candidate };
    }
  }
  return { alreadySent: !inserted, event: candidate };
}

export async function listNotesInEvents(limit: number = 50): Promise<NotesInEvent[]> {
  const bounded = Math.max(1, Math.min(Math.trunc(limit) || 50, MAX_NOTES_IN_EVENTS));
  const rawItems = await redis.lrange<string>(notesInEventsKey(), 0, bounded - 1);
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  const events: NotesInEvent[] = [];
  for (const item of rawItems) {
    if (typeof item !== "string") continue;
    try {
      const parsed = JSON.parse(item) as NotesInEvent;
      if (parsed && typeof parsed.id === "string" && typeof parsed.note_id === "string") {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed legacy entries.
    }
  }
  return events;
}
