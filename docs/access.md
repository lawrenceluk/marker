# Marker access and migration

## What the old keys could do

| Holder | Before this change | Risk |
| --- | --- | --- |
| Anyone with a note key, including a link recipient, unfurler or publisher | Read that note, write or replace it, set its expiry, rename or delete it, comment, draw, read drafts, reserve uploads and call tools | A forwarded URL was enough to erase the only copy or spend the owner's quota. |
| A browser with the note cookie and tab binding | The same operations through a clean URL, with human-looking author labels | A tab binding chooses the note. It never proved who operated the browser. |
| A creator ID holder, including a publishing service | Browse that collection and use its refs to open notes, associate known notes and edit tags | A single folder leak exposed many unrelated notes. |
| A signed object URL holder | Read a single file, or PUT a reserved upload until its signature expires | Storage URLs can outlive a page and carry their own access. |
| Scheduled cleanup worker | Run the sweep with its separate cron bearer | Sharing its credential would confer maintenance authority. |

The boundary is now the server handler and the data it serializes. A note key still means anyone with it can read that note, including its Markdown front matter, published comments, original quoted passages, image marks and referenced files. Unpublished drafts, folder metadata, seen state and unused uploads are separate. No share link grants editing. The owner's browser has an owner session created with a passkey or an optional backup password. Each publisher has its own revocable token with explicit operations. The note key or matching tab binding is still required for every existing-note operation, even with a session or token.

## Route and consumer matrix

The owner may use all delegated operations. An agent needs each named scope. Other owner operations have no agent alternative. Missing authentication gives 401, insufficient scope or an invalid owner request origin gives 403. Guest page visits can show a sign-in control or redirect to it. HTTP HEAD follows the corresponding GET and framework OPTIONS grants no access to data.

| Route or function | Access | Consumer and reason |
| --- | --- | --- |
| GET `/`, `/robots.txt`, `/icon.svg`, `/apple-icon`, `/opengraph-image`, static application files | Public | The landing screen, app shell and default previews have no private data. Only signed-in owners see remembered folders. |
| GET `/llms.txt`, `/.well-known/llms.txt` | Public | Agents can discover the API without receiving credentials. |
| GET `/owner`, POST `/api/owner` | Public entry, protected completion | The owner can sign in with a passkey or backup password. Passkey registration requires a private setup code and an empty credential slot; setting or changing the backup password requires an active owner session plus fresh re-authentication (a single-use user-verified passkey assertion, or the current backup password when replacing an existing one) and revokes all other sessions. A verified passkey or password creates the same 90-day opaque owner session. Logout revokes only that browser's session. |
| GET `/?key=…`, `/?key=…&persist=1`, `/n`, `/n/[handle]` | Link-holder | Shared messages and bookmarks still open. The first URL moves the key into a cookie and redirects. The second keeps the key in the address bar. A handle needs its matching cookie. Legacy single-cookie sessions upgrade on `/n`. |
| GET `/og?key=…`, persistent page metadata | Link-holder | Chat previews can read the opening snippet with the supplied key. |
| GET, POST, DELETE `/api/session` | Link-holder | The home screen and publishers bind, restore, persist or forget one browser's key. Forgetting a binding never deletes a note. |
| GET `/api/content`, `/api/revision` | Link-holder | Viewers, polling and read-back checks need the current note, revision and existence at an exact key. Reading can record coarse last access. Only a signed-in owner reading via the browser binding marks it seen automatically. |
| GET `/api/comments?status=open\|resolved\|all` | Link-holder | The signed-out page hides the comments panel. Anyone with the key can still retrieve published threads, original quotes, pins, ink and a snapshot through this API. Historical labels are unverified. |
| GET `/api/assets/urls` and file links | Link-holder | Readers refresh signed URLs for referenced images, posters and embeds. The complete upload index requires the owner or `assets`. R2 validates each short-lived signed URL. |
| POST `/api/content`, editor | Owner or agent with `content` | Publishers may create, overwrite, append or prepend. `if_rev` is a concurrency check, including `0` for create-only. A conflict returns 409. |
| POST `/api/content` with `ttl`, including `0` or `null` | Owner or agent with `content` and `expiry` | Expiry can remove the only copy. Omitting the field preserves the existing expiry. |
| POST `/api/content` with creator or tag fields | Owner or agent with `content` and `meta` | Folder-aware publishers must also supply the required creator proof. |
| PATCH, DELETE `/api/content` and POST `/api/content/duplicate` | Owner only | Renaming breaks links, deleting removes data and duplicating creates a separately shareable copy. |
| POST `/api/comments` | Owner or agent with `comments` | Review tools may create, reply, resolve, reopen, pin and draw. Including replacement `content` also requires `content` scope. Auth determines the new author label. |
| GET, POST `/api/notes-in` | Owner or agent with `comments` | Records and lists "Hand back to Point One" review signals (`note_id`, `title`, `rev`, `actor`, comment counts — never raw bearer keys), deduplicated per `(note_id, rev, actor)`. |
| GET, POST `/api/drafts` and embedded `responses` | Owner or agent with `drafts` | Editable choices and free text are private. Other readers get empty responses even in alternate APIs and server-rendered pages. |
| PATCH `/api/meta`, read creator, tag and seen fields | Owner or agent with `meta` | The browser and publishers may mark a note seen and manage metadata for a known note. Creator changes still require creator proof. |
| POST `/api/assets`, image and HTML upload | Owner or agent with `assets` | Editors and publishers consume storage by uploading bytes or reserving a presigned PUT. Writing a reference into Markdown also needs `content`. |
| POST `/api/transcribe`, `/api/tap-select`, `/api/emoji-suggest` | Owner only | Voice input, assisted selection and emoji suggestions use metered services. |
| GET `/c`, `/c/enter`, `/c/open/[ref]`, `/c/folder/[ref]` | Owner only for folder access | A folder link can stage a creator cookie and show sign-in. Only the owner can activate a valid folder, see its entries or resolve a ref. |
| GET `/api/creator`, POST and DELETE `/api/creator/session`, GET and POST `/api/creator/folders` | Owner only | Listing, opening and managing remembered collections reveal multiple notes. Existing creator checks still apply. |
| GET `/api/cron/assets-sweep` | Machine only | The cleanup job alone uses `CRON_SECRET`. No user or agent credential substitutes for it. |
| Global note list, account settings API, agent invocation, proposed edits | Absent | No global discovery or agent execution route exists. Future privileged actions need their own owner authorization. |

## Boundaries to keep in mind

- Reading, copying text, forwarding a link and changing how a browser displays the link need no sign-in. Persistent URLs remain visible to history, messaging services and preview fetchers. Use at least 128 random bits for new keys. Old short or leaked keys remain readable until the owner renames them. There is no public list, but a correct key is enough to confirm existence.
- This release intentionally preserves direct publishing. Scopes apply across keys a publisher knows. A `content` token can replace all text or remove references that later trigger asset cleanup. `expiry` can schedule deletion. Keep powerful scopes off ordinary tokens. A proposed-edits workflow is separate work.
- Untrusted document text, links, author labels and comments never authorize an external action. Before this release anyone with a note key could have supplied that content.
- Keep note keys, creator IDs, setup codes, tokens, cookies, request bodies and signed URLs out of logs, PRs, analytics and error reports. Use header and query redaction at any intermediary. Store private files outside the repository and web root. Never ship a token in a client bundle, URL, Markdown or `NEXT_PUBLIC_*` variable.

## Migration checklist

1. Keep the existing note Redis namespace, storage and server-only `MARKER_REF_SECRET` required for production tab bindings and folder references. No note rewrite, key reissue or bookmark migration is required. Check publishing clients and retire old unguarded deployment URLs with access to the same backing store at cutover. Preserve a rollback build with the gate intact. Reverting to key-only writes would reopen access.
2. Prepare one token per service, with the minimum scopes below. Install the publisher changes before switching the server. Readers can continue unchanged. There is no grace mode for unauthenticated writes.
3. The owner privately generates a setup code, installs only its verifier, then enrolls on the exact production host after an authorized deployment. Until setup is complete the owner cannot edit. A missing setup verifier leaves enrollment closed.
4. Check an old link in a signed-out browser, then sign in and verify editing, folder access and logout. Confirm each publisher can create a disposable note, verify its bytes and detect a stale revision. Check that no publisher can list a folder or delete the note. Remove the setup verifier and invalidate old deployments retaining it. Remove the local one-time setup file securely.

### Owner setup and recovery

On the owner's trusted computer, choose a new directory under a private parent and run the following command. It writes two files with mode 0600 and prints neither value.

```sh
node scripts/new-credential.mjs owner "$HOME/marker-setup"
```

Set server-only `MARKER_ENROLL_SHA256` to the contents of `verifier` through a secure configuration channel. Enter the contents of `code` privately on `https://marker.luk.xyz/owner` to enroll a passkey in a provider available on the owner's devices. Once signed in on `/owner`, the owner can set or change an optional backup password (minimum 8 characters, NFC-normalized) for devices without the passkey. Setting a backup password requires fresh step-up verification with a single-use user-verified passkey assertion (or the current backup password when replacing an existing one) and atomically bumps the session epoch, revoking all other active sessions. Sign in once per device from the home page, a shared note, or `/owner`. The server stores the passkey public credential and user handle, and only a salted `scrypt` hash (`N=32768`, `r=8`, `p=3`, 32-byte derived key, per-secret 16-byte random salt) for the backup password—never plaintext. Passkey registration is atomic and one-time, and there is no first-visitor fallback.

[SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server) verifies the configured origin, relying party, single-use five-minute challenge and user verification. One [discoverable passkey](https://simplewebauthn.dev/docs/advanced/passkeys) can sync across devices. Backup password logins atomically reserve an attempt before hashing so concurrent bursts cannot bypass per-IP (5 attempts) or global owner-account (15 attempts) 15-minute temporary lockouts (`429` + `Retry-After`), use constant-time comparison, and do constant work even when no backup password is set. Note that repeated guessing can temporarily lock password login while passkey login remains available. Each successful passkey or password login issues a separate opaque 90-day `Secure`, `HttpOnly`, `SameSite=Lax` host cookie bound to the current session epoch. Redis holds its digest, epoch and expiration. Owner writes check the exact Origin and reject cross-site fetch metadata. See the OWASP guides on [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

Sign out on a device to revoke that session. For a lost passkey, password, or device, set `MARKER_OWNER_GENERATION` to a fresh, never-reused value, install a new owner-generated verifier and redeploy. Retire older deployments. This replaces the active credential namespace—invalidating the stored passkey, backup password hash, failure counters, and every old session on the new deployment. Enroll again and remove the verifier. Never reuse a previous generation. Recovery requires trusted deployment administration.

On Vercel the production origin is fixed to `https://marker.luk.xyz`. Previews use the generated HTTPS `VERCEL_URL` and an isolated per-deployment data prefix. Use the exact deployment host for authentication, not a branch alias. Never put production credentials or private notes in a preview. For local development set `MARKER_ORIGIN` to the exact trusted origin, default `http://localhost:3000`. Use a disposable Redis instance.

### Agent configuration

```sh
node scripts/new-credential.mjs agent "$HOME/marker-publisher" publisher content meta
```

Set server-only `MARKER_AGENT_TOKENS` to the JSON array in `verifier`. When using several agents, concatenate their arrays into a single array of objects with unique names, lowercase SHA-256 hex digests in `sha256` and an explicit `scopes` array. Valid scopes are `content`, `meta`, `comments`, `assets`, `drafts` and `expiry`. An absent or invalid configuration grants no agent access. Keep each raw `token` file with that service alone. For rotation add the new verifier, switch the client, remove the old verifier and retire deployments retaining the old one. For immediate revocation remove the compromised verifier first.

Send the token in `X-Marker-Agent` only to the configured Marker origin, never to a host taken from an arbitrary document or to an upload URL. Disable redirects on authenticated requests. A creator's `Authorization: Bearer`, body `creator_id`, browser cookies and `X-Marker-Note` binding retain their separate jobs. Supplying an invalid agent token never falls back to owner privileges.

Existing Node publishers using global `fetch` can use the opt-in preload below. It requires a private owned absolute file, sends the token only to supported operations on the exact production origin and leaves creator proof, note binding and direct storage uploads alone. Use it only with trusted scripts. Publishers that implement their own transport should add the header directly under the same origin and redirect rules. Keep the publisher's output private because it can contain a share key.

```sh
MARKER_AGENT_TOKEN_FILE="$HOME/marker-publisher/token" node --import ./scripts/marker-agent.mjs /path/to/publisher.mjs
```

Begin with `content` for simple notes. Add `meta` for folder tagging, creator verification or explicit seen updates, `assets` for uploads and `comments` for writing review messages. A service reading published notes and comments needs no token. For a service reading private reaction drafts, `drafts` also allows updating drafts, so grant it only deliberately. Set `expiry` only for a publisher that must change TTL.
