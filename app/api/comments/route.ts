import { allows, denied, principal, requireAccess } from "@/app/lib/access";
import { createHash } from "node:crypto";
import { displayFrontMatter } from "@/app/lib/frontmatter";
import { NextRequest, NextResponse } from "next/server";
import { requireNoteKey } from "@/app/lib/noteApi";
import { applyNoIndexHeaders } from "@/app/lib/robots";
import { readNote, readAccessedNote, commitComments, MAX_CONTENT_BYTES } from "@/app/lib/notes";
import { applyComments, applyImageReview, locateThreads } from "@/app/lib/comments";

// Bind image additions to the note's lifetime as well as its revision.
function reviewNote(key: string, storageId: string | null, createdAt: number | null) {
  return createHash("sha256").update(JSON.stringify([key, storageId ?? createdAt])).digest("base64url");
}

function json(value: unknown, status = 200) {
  const response = NextResponse.json(value, { status });
  applyNoIndexHeaders(response.headers);
  response.headers.set("Cache-Control", "no-store, private");
  return response;
}
export async function GET(request: NextRequest) {
  const resolved = requireNoteKey(request, request.nextUrl.searchParams.get("key"));
  if (!resolved.ok) return json(resolved.body, resolved.status);
  const { key } = resolved;
  const status = request.nextUrl.searchParams.get("status") ?? "open";
  if (!["open", "resolved", "all"].includes(status))
    return json({ error: "Invalid status" }, 400);
  const viewer = await principal(request);
  const note = await readAccessedNote(key, true);
  if (!note) return json({ error: "Note not found" }, 404);
  return json({
    rev: note.rev,
    content: note.content,
    comments: locateThreads(note.content, note.comments).filter(
      (t) => status === "all" || t.resolved === (status === "resolved"),
    ),
    responses: allows(viewer, "drafts") ? note.responses : [],
    image_review: note.imageReview,
    review_note: reviewNote(key, note.storageId, note.createdAt),
  });
}
export async function POST(request: NextRequest) {
  const auth = await requireAccess(request, "comments");
  if (auth instanceof Response) return auth;
  let body;
  try {
    // Bound parse work, including chunked requests without Content-Length.
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 2 * MAX_CONTENT_BYTES)
      return json({ error: "Request too large" }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  const resolved = requireNoteKey(request, body.key);
  if (!resolved.ok) return json(resolved.body, resolved.status);
  const { key } = resolved;
  if (!Number.isSafeInteger(body.if_rev) || body.if_rev < 0)
    return json({ error: "if_rev is required" }, 400);
  if (body.content !== undefined && typeof body.content !== "string")
    return json({ error: "Content must be a string" }, 400);
  if (
    typeof body.content === "string" &&
    Buffer.byteLength(body.content) > MAX_CONTENT_BYTES
  )
    return json({ error: "Content exceeds 1 MiB" }, 413);
  if (body.content !== undefined && !allows(auth, "content")) return denied();
  const before = await readNote(key, true);
  if (!before) return json({ error: "Note not found" }, 404);
  if (before.rev !== body.if_rev)
    return json(
      {
        error: "Note or comments changed; reload and review before retrying",
        rev: before.rev,
      },
      409,
    );
  const reviews = Array.isArray(body.operations) && body.operations.length <= 50 &&
    body.operations.some((op: { action?: unknown } | null) => op?.action === "draw" || op?.action === "pin");
  if (reviews) {
    if (typeof body.review_note !== "string")
      return json({ error: "Image review snapshot is required" }, 400);
    if (body.review_note !== reviewNote(key, before.storageId, before.createdAt))
      return json({ error: "Note changed; reopen it before adding image marks", rev: before.rev }, 409);
  }
  let comments;
  let ink;
  const agent = auth.kind === "agent";
  try {
    const author = agent ? "Agent" : "You";
    if (reviews) {
      ({ comments, ink } = applyImageReview(before.content, before.comments, before.imageReview, body.operations, before.rev, author));
    } else {
      comments = applyComments(before.content, before.comments, body.operations, before.rev, author);
    }
  } catch (error) {
    return json({ error: (error as Error).message }, 400);
  }
  const content = body.content ?? before.content;
  const result = await commitComments(key, before, content, comments, agent ? "agent" : "human", ink);
  if (result.status !== "ok")
    return json(
      {
        error:
          result.status === "missing"
            ? "Note not found"
            : "Note or comments changed; reload and review before retrying",
        rev: result.status === "conflict" ? result.rev : undefined,
      },
      result.status === "missing" ? 404 : 409,
    );
  return json({
    rev: before.rev + 1,
    content,
    front_matter: displayFrontMatter(content),
    comments: locateThreads(content, result.comments),
    responses: allows(auth, "drafts") ? before.responses : [],
    image_review: ink ?? before.imageReview,
    review_note: reviewNote(key, result.storageId, before.createdAt),
  });
}
