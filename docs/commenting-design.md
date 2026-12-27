# Commenting prototype

Historical design. The [access matrix](access.md) supersedes the original access and label rules below. Reading published feedback needs a link. Writing requires owner sign-in or a scoped agent token.

Recommendation: add quote-anchored threads to the existing reader, with a phone-sized sheet and a revision-checked API. Keep the raw Markdown editor. This is a prototype for review, not a production rollout.

## Anchors and editing

Store the selected raw Markdown as `exact`, 48 UTF-16 code units of `prefix`/`suffix`, and a source `position:{start,end}`. This retains the [W3C-inspired text quote](https://www.w3.org/TR/annotation-model/#text-quote-selector) fallback but gives repeated passages their own source positions. Rendered text leaves carry parser-derived source offsets; selections spanning bold or links include intervening Markdown syntax. New composers show the actual rendered selection, and existing thread quote labels strip Markdown for display. Stored quotes and source offsets remain raw. Partial selections through decoded entities/escapes and fenced code without parser positions are still unsupported; select surrounding text instead.

Every content-changing write maps stored ranges through a server-side old→new character diff before committing. A range wholly preserved by the diff is shifted and verified against the exact quote; insertion/deletion inside it marks the anchor Outdated (`position:null`) rather than jumping to another matching phrase. Outdated stays explicit on subsequent writes. Threads without offsets or with unusable offsets, and diff computation failures, retain exact/prefix/suffix lookup as a fallback. Successful legacy lookup acquires offsets during the next content write. Mapping applies to overwrite, append, prepend, old content-only clients, raw-editor saves and atomic content-plus-operations requests.

Use [jsdiff](https://github.com/kpdecker/jsdiff)'s Myers-based `diffChars` on the server, bounded to 50 ms / 2,048 edits. It handles Unicode code points; mapping uses change-string lengths for UTF-16 offsets. Known append/prepend operations supply exact insertion diffs, avoiding ambiguity when identical passages are inserted at either end. `diff` 9 has no runtime dependencies; a standalone measurement bundle of the mapper plus diff code is 4,852 bytes minified / 2,035 bytes gzipped, and it is not imported by client components. This keeps a maintained diff algorithm out of the browser and avoids maintaining a custom diff engine. The previous quote-only approach remains the bounded-work fallback. Snapshot diffs still cannot infer author intent among indistinguishable edits/moves of identical text without an edit-operation history.


## Storage and concurrency

Use a separate JSON `comments` field in the existing `note:{key}` hash, with a maximum 100 threads, 100 messages per thread, 4,000 characters per message, 8,000 per quote and 256 KiB total comments. This is logically separate from content but physically shares its lifecycle: existing Lua writes preserve the field, rename moves it, TTL changes apply to it, expiry/delete remove it. No independent Redis key or migration is needed. Content keeps its 1 MiB limit.

A shared `rev` increments for every successful content or comments mutation. Every write now reads a snapshot and commits content plus mapped comments in one Lua compare-and-swap checking existence, revision, previous source and previous comments. Diffing occurs before the CAS; a competing write invalidates the entire computation, so no stale map can commit and there is no intermediate state with new content and old anchors. `if_rev` callers get 409 on a race. Old unconditional clients reread/rediff/recompose and retry up to eight times, returning 409 under sustained contention. In particular, two unconditional appends/prepends retain both edits. Rename and TTL remain inside the existing Redis hash lifecycle; legacy migration retains its remaining TTL.

Comments require `if_rev`, and an optional content edit plus all comment operations commit atomically. Shared revision checks conservatively make unrelated replies conflict with content edits. Timestamps and IDs are server-generated. There is no history or exactly-once retry token: after a network timeout, reread to determine whether the action committed.

## Roles and visibility

Lawrence's decision: exactly two labels. Browser cookie requests are `You`; explicit-key API requests are `Agent`. No names or role picker. These labels describe the request path and cannot prove a human/agent identity. Any bearer-key holder can use either request path and can read, reply, edit, resolve or reopen. Persist links still grant full access. Comments load automatically in view mode after hydration; they are never serialized into initial page HTML or included in metadata, OG images or preview snippets. This is presentation hiding, not separate access control.

## Comment rail

At 1120px and wider the rail starts 72px beyond the reading column and is 320px wide. Each attached open thread shows its first two messages, clamped to four lines each. A button opens the existing dialog at the preview, with the reply field focused. Closing it returns keyboard focus to the preview. The list still includes outdated and resolved threads when requested. The image lightbox keeps its own pin tools.

`CommentRail` measures the first rendered text fragment of each highlight, or the centre of an inline image pin, relative to the rail. `layoutRail` sorts these anchors and moves each preview down just enough to clear preceding previews by 16px. The slot for a selection includes the expanded controls, tooltips and emoji picker. An open thread replaces its preview and reserves its measured height. Recalculate from the original anchors after reflow, image decoding, embed resizing and replies so gaps disappear when controls close. A long stack extends the page. Opening a modal thread holds the underlying page in place.

## Selection and phone interaction

Select text, adjust the handles and tap Comment or React. Selected text uses the high-contrast slab. The floating controls, shortcut tooltips, phone bar and composer use the same Cream surface as the comment rail.

Desktop shows 48 px comment and reaction buttons in a pill 16 px to the right of the column, centred on the last line of the selection. When there is too little room for the widest group (209 px plus 8 px), the pill sits 8 px below the last line, aligned to its right edge. C comments and E reacts while the selection is visible. The shortcuts ignore modifiers, typing and composition so Cmd/Ctrl+C still copies. Hover or focus to see the keys. React swaps the pill for the reaction bar in place.

Hold V to speak a comment. Pressing V with a selection fixes the range and starts recording; a status at the bottom of the screen shows when the microphone is live. Releasing V transcribes the audio and posts the comment to that range through the same path as a typed one, with no confirm step. Escape cancels, and so does pressing Command or switching windows, because the browser then never reports V going up. Leaving the reader before a transcript arrives drops it. A comment never saves while an image is open for marking; it waits until the image closes. If the browser's microphone prompt outlasts the first hold, the selection stays and the status asks for V again. An empty or failed transcript posts nothing and says so. If the transcript can't be saved, it opens in the composer instead of being lost. A hold is limited to two minutes; reaching the limit opens the transcript in the composer rather than posting it.

`POST /api/transcribe` takes a 16 kHz mono 16-bit WAV, which the browser converts its recording to, with the same note authorization as comments and returns `{text}`. The browser and Marker drop the audio after that one request; nothing is written to Redis or R2, and logs carry only a provider status. It calls `marker-transcribe`, a small Cloudflare Worker in `workers/transcribe` that runs Whisper large-v3-turbo on Workers AI and accepts only Marker's shared secret. Marker needs `TRANSCRIBE_URL` and `TRANSCRIBE_SECRET`; without them the endpoint answers 503. The Worker deploys separately, with `npx wrangler deploy` in that folder. Recordings are limited to about two minutes, each client to 60 an hour, and all clients together to 500 a day.

On phones, the bar sits at the bottom of the screen with an ink rule above it and 64 px of height plus the safe area. React and Comment sit on the right. React opens suggested reactions, search and Back. Smaller and Larger appear only after a double-click or double-tap. They sit before a divider in the desktop pill or on the left of the phone bar.

Marker scrolls a settled selection into view if the bar covers the end or if the selection fills the viewport. The selected range stays intact. The phone layout leaves 128 px of bottom clearance and hides scroll arrows while selection controls are open. Native non-passive touch listeners on the two action buttons preserve selection, suppress the default and compatibility click, and activate only on a release inside the button without sliding away.

The controls appear after a mouse drag ends, after 140 ms of quiet following keyboard selection, or after 350 ms of quiet on first touch selection. While the handles move, the controls follow overlapping adjustments once per animation frame. Hit testing pauses and resumes after 350 ms of quiet even if iOS omits touchend. If a handle move and a long press look alike, prefer following. A disjoint range restarts the delay. Scrolling or collapsing the selection hides the controls and disables hit testing immediately. Native selection callouts and document gestures remain available.

The compact composer focuses during the tap so iOS can open the keyboard immediately. Use the send icon to post. On desktop, Enter or Cmd/Ctrl+Enter sends and Shift+Enter inserts a newline. On mobile, Return inserts a newline. Enter during IME composition never submits.

Subtle highlights open existing threads with a focused reply. Resolve/reopen/close use icons. A comments icon and open-count badge live in the existing toolbar; the list can include resolved and outdated threads. Below the rail breakpoint, tablets use a selection-adjacent popover and phones use a compact bottom sheet above the keyboard. All three layouts follow the page's dark mode. A native dialog manages focus/dismissal. The [selectionchange event](https://developer.mozilla.org/en-US/docs/Web/API/Document/selectionchange_event) tracks handle adjustments. There is no mode toggle, persistent instruction panel or additional UI dependency. Comments reload after local revision changes or opening the list, but a newer server snapshot never replaces the viewed content automatically. A five-button toolbar shows Home, Share, Comments, Edit and More in one row. Share contains the existing persistent-link toggle and Copy link (available while persistent is on); More pairs icons with Search, Copy text, Change key and the existing two-click Delete confirmation. Native popovers support outside tap, Escape and keyboard focus; arrow keys move between their actions.

Before: enable mode → select → bottom button → focus field → type → post (6 steps). After: select → nearby icon → type → send (4 steps). Automated iPhone-sized WebKit tests use touch taps and verify focus without clicking the input; actual iOS keyboard/callout behavior still needs a physical phone trial.

## Update nudge

`GET /api/revision` reads only the namespaced hash's `rev` field in one Redis command and returns `{rev}` with no-store/noindex headers; a missing or legacy note returns zero. The reader checks while visible, every 20 seconds, backing off to 60 seconds after three unchanged responses (or errors). Hiding the document clears the timer and aborts an in-flight check. Visibility return and window focus trigger an immediate check. No content is fetched by polling.

A higher server revision shows a small “Updated · tap to refresh” pill. Only tapping it refreshes content and comments in place. The pill is deferred while editing or a comment dialog is open; drafts and selections remain intact. Successful own writes advance the local revision and do not nudge. This detects greater revisions only: deletion/recreation at a lower revision is not a notification. A renamed key remains a new address, as before.

## API

Use the origin of the supplied note link, especially for staging. Never substitute the production origin for a Preview link.

- `GET /api/comments?key=KEY&status=open` (default open; also resolved/all) returns `{rev, content, comments}` in one snapshot. Each thread includes its original `anchor`, `created_rev`, `resolved`, `messages`, and current `location` (`attached` with raw source `start`, `end`, `text`, or `outdated` with `text:null`).
- `POST /api/comments` takes `{key, if_rev, operations, content?}`. Operations are `{action:"create",start,end,text}`, `{action:"reply",id,text}`, `{action:"resolve",id}` or `{action:"reopen",id}`; 1–50 per request. Create offsets address the content from `if_rev`, before any replacement content in that request.
- Example agent flow: GET open comments; review current source and original/current quotes; POST a revised `content` and operations `[{action:"reply",id,text:"Updated that section."},{action:"resolve",id}]` with that `if_rev`. GET again to verify. If a thread is outdated, read its original quote and conversation before acting.
- Error statuses: 400 invalid input/limits, 404 missing note, 409 revision race, 413 oversized request/content. All comments responses use no-store and noindex headers. Existing `/api/content` remains compatible.

## Staging isolation

When `VERCEL_ENV=preview`, every note and legacy key is prefixed with `marker-commenting-preview-v1:`. This includes content APIs, comments, rename/delete and OG reads. Other environments retain existing key names. This is the approved minimum isolation if the Git integration gives Preview the production Redis credentials; Redis account-level billing and capacity are still shared. Production/Preview credential allocation is unverified because this machine has no Vercel CLI login. Preview builds intentionally share one prototype namespace so a branch rebuild preserves the demo.

Opening `/?key=commenting-demo-v1&persist=1` in Preview atomically creates an absent synthetic commenting demo with an open You thread and Agent reply, a resolved thread, and an outdated thread. It expires after seven days without resetting an existing note. The separate tool-sharing selection trial is now a test fixture only and is no longer seeded or linked in the application. Vercel Git integration supplies the Preview deployment; it remains protected by Vercel sign-in.

## Rejected alternatives

- Untransformed offsets alone: edits before a selection move the anchor silently; offsets now transform on writes and verify the exact quote.
- Fuzzy/LLM re-anchoring: guesses can attach a request to the wrong passage.
- Rendered quote search directly in raw Markdown: fails across formatting, links and escaping.
- Separate Redis comments key: adds cross-key expiry, rename and delete failure modes without a prototype benefit.
- Independent comment revisions: less contention, but more conflict contracts for atomic edit-and-resolve.
- Accounts, permissions, notifications, CRDTs, history and a rich editor: expand this focused trial into a different product.
- Hide comments from key-bearing persist visitors as “private”: cannot enforce that with the existing bearer credential.

## Approved decisions and remaining limits

Lawrence approved comments being readable by every bearer-link holder and exact-quote anchoring with the Outdated fallback. You/Agent roles and the staging trial are also decided. Merge/deploy to production still requires separate review.

Known limits: no authenticated identity, no per-thread delete/edit, no manual reattachment, no history/undo, no notifications, no actual iPhone keyboard/callout evidence yet, shared-demo contention, and Preview API calls blocked by Vercel protection unless the caller already has authorized access.

## Tap-to-select

The viewer adds double-tap selection on coarse-pointer devices and double-click selection on desktop; a single mobile tap does not start auto-selection. It uses `touch-action: manipulation` so double tap does not invoke browser zoom while pan and pinch remain available. Links, controls, and thread marks keep their own tap behavior. The client generates deduplicated raw-Markdown spans around the hit word (word, directional phrases, punctuation-bounded clause, sentence, and line/list item/heading where distinct), then shows the ranked top pick as a native selection beside the existing comment bubble. The −/+ chips move one distinct span size smaller/larger per tap. The bubble opens the unchanged composer and stores selected raw source offsets. Existing drag selection and long-press handle adjustments retain their original path.

Lawrence approved using Jev with note context in the tested staging flow for normal use. The UI and route are no longer limited to Preview. There are no comparison controls, URL overrides, timing labels, or trial links in the product. A small spinner appears with no selected text for at least 200 ms; a ready Jev answer then settles one selection, or the focused heuristic settles at 700 ms. A late answer never changes the selection. A missing key, 800 ms upstream timeout, invalid answer, or service error also uses the heuristic. Superseding gestures and opening the composer abort outstanding requests. Jev is guided toward a short meaningful phrase; a modest lead for a broad span is calibrated toward a plausible focused phrase, while a decisive broad choice remains available.

Only a capped nearby passage (at most 2,200 UTF-16 characters) and up to 15 candidate quotes reach the route. Its 8 KiB body limit excludes note keys, full notes, comments, and credentials from the TypeSafe request; it logs no content. The route makes one Choice request pinned to `jev-1.13.0`. The `sfo1` region setting stays because TypeSafe's documented endpoint is on the West Coast, but no measured latency improvement is claimed. A client abort may not cancel work already accepted upstream. The test suite uses a fictional tool-sharing brief as a fixture; no running app route seeds it.

This is a line-oriented prototype: clause splitting is punctuation-based rather than grammatical, and CJK segmentation depends on `Intl.Segmenter`. Links and common inline formatting are kept whole when candidate boundaries intersect them. The existing renderer still cannot map partial selections through decoded entities or unpositioned fenced code. Native iOS callout and keyboard behavior need a physical-device trial; automated iPhone-sized WebKit covers DOM touch behavior only.

The full emoji search picker opens only after tapping Search and may cover selected text as an intentional overlay. Selection action buttons, the compact reaction bar, size chips and compact error remain outside selected rects on touch screens.
