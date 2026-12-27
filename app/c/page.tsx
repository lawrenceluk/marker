import { isOwner } from "../lib/access";
import { OwnerControl } from "../components/OwnerControl";
import type { Metadata } from "next";
import Link from "next/link";
import { cookies, headers } from "next/headers";
import { CREATOR_COOKIE, normalizeCreatorId } from "../lib/creatorId";
import {
  CREATOR_SORTS,
  clientFingerprint,
  creatorHash,
  folderRef,
  listCreatorNotes,
  parseTagFilter,
  type CreatorListing,
  type CreatorSort,
} from "../lib/creators";
import { folderHref } from "../lib/folderHref";
import { FolderNav } from "../components/FolderNav";
import { FolderTagChips } from "../components/FolderTagChips";
import { primaryButtonClass, secondaryButtonClass, textInputClass } from "../components/controlStyles";

export const metadata: Metadata = { title: "Marker folder" };

type SearchParams = { enter?: string; tag?: string | string[]; sort?: string; cursor?: string; error?: string; folder?: string };

const SORT_LABELS: Record<CreatorSort, string> = { updated: "Updated", created: "Created", title: "Title" };

const ERRORS: Record<string, string> = {
  invalid: "That isn’t a valid creator id.",
  not_found: "No folder exists for that creator id.",
  limited: "Too many failed lookups. Try again in a few minutes.",
  missing_note: "That note is no longer in this folder.",
  wrong_folder: "That id belongs to a different folder.",
};

function formatDate(ms: number | null) {
  if (ms === null) return "—";
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default async function CreatorFolder({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const jar = await cookies();
  if (!await isOwner(jar)) return (
    <main className="note-shell">
      <FolderNav canForget={false} />
      <div className="space-y-4">
        <h1 className="page-title">Sign in to open folders</h1>
        <OwnerControl enterFolder={params.enter === "1"} />
      </div>
    </main>
  );
  const id = normalizeCreatorId(jar.get(CREATOR_COOKIE)?.value);
  const rawTags = params.tag === undefined ? [] : Array.isArray(params.tag) ? params.tag : [params.tag];
  const filter = parseTagFilter(rawTags);
  const tags = "error" in filter ? [] : filter.tags;
  const sort = CREATOR_SORTS.includes(params.sort as CreatorSort) ? (params.sort as CreatorSort) : "updated";
  const cursor = Math.max(0, Number(params.cursor) || 0);

  let error = params.error ? ERRORS[params.error] ?? null : "error" in filter ? filter.error : null;
  let listing: CreatorListing | null = null;
  if (id && (!params.folder || folderRef(creatorHash(id)) === params.folder)) {
    const result = await listCreatorNotes(id, { tags, sort, cursor, client: clientFingerprint(await headers()) });
    if (result.status === "ok") listing = result.listing;
    else error = ERRORS[result.status];
  }

  return (
    <div className="min-h-screen bg-background">
      <main className="note-shell">
        <FolderNav canForget={listing !== null} />

        {error && (
          <div role="alert" className="banner-error mb-6">
            {error}
          </div>
        )}

        {listing ? <Folder listing={listing} tags={tags} sort={sort} cursor={cursor} /> : <PasteId folder={params.folder} tags={tags} />}
      </main>
    </div>
  );
}

function PasteId({ folder, tags }: { folder?: string; tags: string[] }) {
  return (
    <form method="post" action="/api/creator/session" className="flex items-center gap-3">
      {folder && <input type="hidden" name="folder" value={folder} />}
      {tags.map(tag => <input key={tag} type="hidden" name="tag" value={tag} />)}
      <input
        name="creator_id"
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        aria-label="Creator id"
        placeholder="Creator id"
        className={`min-w-0 flex-1 ${textInputClass("mono")}`}
      />
      <button type="submit" className={primaryButtonClass("md")}>Open</button>
    </form>
  );
}

function Folder({ listing, tags, sort, cursor }: { listing: CreatorListing; tags: string[]; sort: CreatorSort; cursor: number }) {
  return (
    <div className="flex flex-col gap-6">
      <header className="space-y-1">
        <h1 className="page-title">{listing.creator_name ?? "Untitled folder"}</h1>
        <p className="text-sm text-muted">
          {listing.total} {listing.total === 1 ? "note" : "notes"}{tags.length ? ` tagged ${tags.join(" + ")}` : ""}
        </p>
      </header>

      {(listing.tags.length > 0 || tags.length > 0) && (
        <FolderTagChips tags={listing.tags} selected={tags} sort={sort} />
      )}

      <div className="sort" aria-label="Sort">
        {CREATOR_SORTS.map(option => (
          <Link prefetch={false}
            key={option}
            href={folderHref(tags, option)}
            aria-current={option === sort ? "true" : undefined}
            className="sort-option"
          >
            {SORT_LABELS[option]}
          </Link>
        ))}
      </div>

      {listing.notes.length === 0 ? (
        <p className="list-empty">No notes here yet.</p>
      ) : (
        <ul className="list">
          {listing.notes.map(note => (
            <li key={note.ref} className="list-row">
              <a href={`/c/open/${note.ref}`} className="list-link">
                <span className="list-title">
                  {note.unseen && <span className="list-dot" aria-hidden="true" />}
                  <span>{note.title || "Untitled note"}</span>
                  {note.unseen && <span className="sr-only"> (new)</span>}
                </span>
                <span className="list-meta">
                  <span>{formatDate(sort === "created" ? note.created_at : note.updated_at)}</span>
                  {note.expires_at !== null && <span>Expires {formatDate(note.expires_at)}</span>}
                  {note.tags.map(tag => <span key={tag} className="tag tag-small">{tag}</span>)}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      {(cursor > 0 || listing.next_cursor !== null) && (
        <div className="flex justify-between text-sm">
          {cursor > 0 ? <Link prefetch={false} href={folderHref(tags, sort, 0)} className={secondaryButtonClass()}>First page</Link> : <span />}
          {listing.next_cursor !== null && (
            <Link prefetch={false} href={folderHref(tags, sort, listing.next_cursor)} className={secondaryButtonClass()}>More</Link>
          )}
        </div>
      )}
    </div>
  );
}
