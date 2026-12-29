import { allows, denied, principal, requireAccess } from "@/app/lib/access";
import { FRONT_MATTER_HEADER } from "@/app/lib/frontmatterBody";
import { displayFrontMatter } from "@/app/lib/frontmatter";
import { NextRequest, NextResponse } from "next/server";
import { normalizeKey } from "@/app/lib/key";
import { requireNoteKey } from "@/app/lib/noteApi";
import {
  applyHandleSessionCookie,
  clearHandleSessionCookie,
  parseSessionOrder,
  persistFromCookie,
  SESSION_ORDER_COOKIE,
} from "@/app/lib/noteSession";
import {
  MAX_CONTENT_BYTES,
  MAX_TTL_SECONDS,
  WRITE_MODES,
  WriteMode,
  deleteNote,
  isUnseen,
  markSeen,
  readAccessedNote,
  renameNote,
  writeNote,
  type Note,
} from "@/app/lib/notes";
import { applyNoIndexHeaders } from "@/app/lib/robots";
import {
  CREATOR_FORBIDDEN,
  CREATOR_REQUIRED,
  creatorHash,
  parseCreatorParams,
  requestCreatorId,
} from "@/app/lib/creators";
import { r2Config } from "@/app/lib/r2";
import { assetSummaries, referencedAssets } from "@/app/lib/assets";
import { deleteAssetObjects, runAfter } from "@/app/lib/assetJobs";
import { noteFolderHref } from "@/app/lib/folders";

function json(data: unknown, status = 200) {
  const response = NextResponse.json(data, { status });
  applyNoIndexHeaders(response.headers);
  response.headers.set("Cache-Control", "no-store, private");
  return response;
}

export async function GET(request: NextRequest) {
  const resolved = requireNoteKey(request, request.nextUrl.searchParams.get("key"));
  if (!resolved.ok) {
    return json(resolved.body, resolved.status);
  }
  const { key, browser } = resolved;

  const viewer = await principal(request);
  const note = await readAccessedNote(key, true);
  // A tab binding alone cannot mark a shared note seen for its owner.
  if (note && browser && viewer?.kind === "owner") {
    const seen = await markSeen(key);
    if (seen) Object.assign(note, { seenRev: seen.rev, seenAt: seen.seenAt });
  }

  // Same shape either way, so callers never have to branch on `exists` before
  // reading a field. A note that doesn't exist reads as rev 0, which is also
  // the value `if_rev` wants for create-only-if-absent.
  if (!note) {
    return json({
      content: null,
      responses: [],
      exists: false,
      note_id: null,
      rev: 0,
      updated_at: null,
      created_at: null,
      last_accessed_at: null,
      seen_rev: null,
      seen_at: null,
      unseen: false,
      expires_at: null,
      size: 0,
      has_creator: false,
      creator_name: null,
      creator_linked: false,
      creator_folder_href: null,
      tags: [],
      assets: [],
    });
  }

  return json({
    content: note.content,
    ...(request.headers.has(FRONT_MATTER_HEADER) ? { front_matter: displayFrontMatter(note.content) } : {}),
    responses: allows(viewer, "drafts") ? note.responses : [],
    exists: true,
    note_id: note.storageId ?? null,
    rev: note.rev,
    updated_at: note.updatedAt,
    created_at: note.createdAt,
    last_accessed_at: note.lastAccessedAt,
    seen_rev: allows(viewer, "meta") ? note.seenRev : null,
    seen_at: allows(viewer, "meta") ? note.seenAt : null,
    unseen: allows(viewer, "meta") && isUnseen(note),
    expires_at: note.expiresAt,
    size: Buffer.byteLength(note.content, "utf8"),
    ...creatorFields(request, note, allows(viewer, "meta")),
    assets: assetSummaries(r2Config(), allows(viewer, "assets") ? note : referencedAssets(note)),
  });
}

/** The raw id is never stored, so it can never be returned; only whether the caller's id matches. */
function creatorFields(request: NextRequest, note: Note, allowed: boolean) {
  if (!allowed) return { has_creator: false, creator_name: null, creator_linked: false, creator_folder_href: null, tags: [] };
  const id = requestCreatorId(request);
  return {
    has_creator: note.cid !== null,
    creator_name: note.creatorName,
    creator_linked: Boolean(note.cid && id && creatorHash(id) === note.cid),
    creator_folder_href: noteFolderHref(note.cid),
    tags: note.tags,
  };
}

export async function POST(request: NextRequest) {
  const auth = await requireAccess(request, "content");
  if (auth instanceof Response) return auth;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const resolved = requireNoteKey(request, body.key);
  if (!resolved.ok) {
    return json(resolved.body, resolved.status);
  }
  const { key } = resolved;

  const { content } = body;
  if (typeof content !== "string") {
    return json({ error: "Content must be a string" }, 400);
  }

  // Cheap rejection before the round trip; the write script enforces the same
  // limit on the resulting document, which is what actually matters for append.
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
    return json(
      { error: `Content exceeds the ${MAX_CONTENT_BYTES} byte limit` },
      413
    );
  }

  const mode = (body.mode ?? "overwrite") as WriteMode;
  if (!WRITE_MODES.includes(mode)) {
    return json(
      { error: `Mode must be one of: ${WRITE_MODES.join(", ")}` },
      400
    );
  }

  let ifRev: number | undefined;
  if (body.if_rev !== undefined && body.if_rev !== null) {
    ifRev = Number(body.if_rev);
    if (!Number.isInteger(ifRev) || ifRev < 0) {
      return json({ error: "if_rev must be a non-negative integer" }, 400);
    }
  }

  // Omitted leaves any existing expiry alone; null or 0 clears it.
  let ttl: number | null | undefined;
  if (body.ttl !== undefined) {
    if (!allows(auth, "expiry")) return denied();
    if (body.ttl === null) {
      ttl = null;
    } else {
      ttl = Number(body.ttl);
      if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_TTL_SECONDS) {
        return json(
          { error: `ttl must be an integer between 0 and ${MAX_TTL_SECONDS} seconds` },
          400
        );
      }
    }
  }

  const creator = parseCreatorParams(body, request);
  if (!creator.ok) {
    return json({ error: creator.error }, 400);
  }

  if (creator.touchesCreator && !allows(auth, "meta")) return denied();
  const result = await writeNote(key, content, { mode, ifRev, ttl, creator: creator.change, actor: auth.kind === "agent" ? "agent" : "human" });

  if (!result.ok) {
    if (result.reason === "forbidden") {
      return json({ error: CREATOR_FORBIDDEN }, 403);
    }
    if (result.reason === "no_creator") {
      return json({ error: CREATOR_REQUIRED }, 400);
    }
    if (result.reason === "too_large") {
      return json(
        {
          error: `Resulting note is ${result.size} bytes, over the ${MAX_CONTENT_BYTES} byte limit`,
        },
        413
      );
    }

    // Hand back the current state so a caller can merge without a second GET.
    return json(
      {
        error: "Note has changed since if_rev",
        rev: result.rev,
        content: result.content,
      },
      409
    );
  }

  return json({
    success: true,
    rev: result.rev,
    updated_at: result.updatedAt,
    expires_at: result.expiresAt,
    size: result.size,
    ...(request.headers.has(FRONT_MATTER_HEADER) ? { front_matter: displayFrontMatter(result.content) } : {}),
    ...(creator.generatedId ? { creator_id: creator.generatedId } : {}),
    has_creator: allows(auth, "meta") && result.hasCreator,
    tags: allows(auth, "meta") ? result.tags : [],
  });
}

/**
 * Rename the current note's key. Content, rev, and expiry move with it.
 * The destination must be free — we never overwrite another note.
 */
export async function PATCH(request: NextRequest) {
  const auth = await requireAccess(request);
  if (auth instanceof Response) return auth;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const explicitKey = normalizeKey(body.key);
  const resolved = requireNoteKey(request, body.key);
  if (!resolved.ok) {
    return json(resolved.body, resolved.status);
  }
  const { key: currentKey, handle } = resolved;
  const newKey = normalizeKey(body.new_key);
  if (!newKey) {
    return json({ error: "new_key is required" }, 400);
  }

  if (currentKey === newKey) {
    return json({ success: true, key: currentKey, renamed: false });
  }

  const result = await renameNote(currentKey, newKey);

  if (!result.ok && result.reason === "exists") {
    return json({ error: "That key already exists" }, 409);
  }

  if (!result.ok && result.reason === "not_found") {
    // A bound tab can adopt a new key for an unsaved note. An explicit missing key is a 404.
    if (explicitKey) {
      return json({ error: "Note not found" }, 404);
    }
  } else if (!result.ok) {
    return json({ error: "Failed to rename key" }, 500);
  }

  const persist = handle ? persistFromCookie(request, handle) : false;
  const response = json({ success: true, key: newKey, renamed: true });
  if (handle) {
    applyHandleSessionCookie(
      response.cookies,
      request.cookies,
      handle,
      newKey,
      persist
    );
  }
  return response;
}

/** Delete the current note and clear the session. */
export async function DELETE(request: NextRequest) {
  const auth = await requireAccess(request);
  if (auth instanceof Response) return auth;
  let body: Record<string, unknown> = {};
  try {
    const text = await request.text();
    if (text) {
      body = JSON.parse(text) as Record<string, unknown>;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    }
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const resolved = requireNoteKey(request, body.key);
  if (!resolved.ok) {
    return json(resolved.body, resolved.status);
  }
  const { key, handle } = resolved;

  const { assetNs, assetIds } = await deleteNote(key);
  const config = r2Config();
  if (config && assetNs && assetIds.length) runAfter(() => deleteAssetObjects(config, assetNs, assetIds));

  const response = json({ success: true });
  if (handle) {
    const order = parseSessionOrder(
      request.cookies.get(SESSION_ORDER_COOKIE)?.value
    ).filter((h) => h !== handle);
    clearHandleSessionCookie(response.cookies, handle, order);
  } else {
    clearHandleSessionCookie(response.cookies, null);
  }
  return response;
}
