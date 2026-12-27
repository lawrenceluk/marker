# Marker

Marker is a Markdown notebook with link sharing. Anyone with a note's key can read it. A passkey unlocks the owner's editor and folders. Trusted publishers can use scoped API tokens. See the [access matrix and rollout guide](docs/access.md) before upgrading an existing deployment.

## Reading and sharing

Open `/?key=…` to move a key into a browser cookie and continue at a clean, per-tab address. Use `/?key=…&persist=1` for a bookmarkable address that keeps the key visible and can show a text preview in messaging apps. The home page stays independent of the last note opened. Readers can copy text and share the same link without signing in. Search indexing is discouraged, but anyone who gets a key can read the note. Keep private keys and signed URLs out of logs.

The link also grants access to published comments, including resolved threads, original quotes and image annotations through the API. Review this material before forwarding a note. Private reaction drafts, folder membership and unused uploads stay separate.

## Editing and publishing

- Sign in once per device to edit Markdown, comment, pin or draw on images, save [reaction drafts](docs/reactions.md), use voice tools, rename, duplicate or delete. An owner session lasts 90 days. Sign out to revoke it.
- Organize notes with private [creator folders and tags](docs/creators.md). Folder links require the owner's passkey session. Share an individual note with other readers.
- Paste or upload [images](docs/images.md) and add sandboxed [HTML embeds](docs/embeds.md). Private R2 storage serves signed URLs. Uploads retain metadata such as EXIF. External images reveal viewer IP addresses to their hosts.
- Read [the API brief](app/lib/agentPrompt.ts) or fetch `/llms.txt`. Agent writes need `X-Marker-Agent`. Use `if_rev` to detect concurrent writes, `0` to create only if absent, or atomic append and prepend modes. There is no version history. A separate `expiry` grant controls TTL.
- Use [the migration checklist](docs/access.md#migration-checklist) to enroll the owner's passkey, provision each publisher independently and verify old links. No sign-in is required to read a known link.

To leave a comment, select a passage and tap the speech bubble. The comments button opens existing threads. Editing the note moves anchors with the passage where possible and marks changed quotes as outdated. New owner comments are labeled **You** and authenticated publisher comments are labeled **Agent**. Older labels are unverified. See the [commenting design](docs/commenting-design.md) and [Marker skill proposal](docs/marker-skill-proposal.md) for background.

## Development

Use Node.js 24, npm and a disposable Upstash-compatible Redis instance. Configure server-only `KV_REST_API_URL` and `KV_REST_API_TOKEN` in `.env.local`. Use separate development credentials and follow [owner setup](docs/access.md#owner-setup-and-recovery) to enable editing. The default local origin is [localhost:3000](http://localhost:3000).

```sh
npm ci
npm run dev
```

Image and embed support requires `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET`. Configure `CRON_SECRET` for the daily cleanup scheduled in `vercel.json`, and `RESEND_API_KEY` plus `ALERT_EMAIL_TO` for alerts. See [bucket and CORS setup](docs/images.md#r2-bucket-setup). Run `npm run embeds:shell` to pre-upload the content-addressed embed shell or pass `-- --print` to preview it.

## Checks

Install `redis-server` and OpenSSL. Unit and browser fixtures use disposable local Redis and synthetic authentication. The browser suite runs against a built Next.js application with a temporary HTTPS server. The phone-sized WebKit project emulates a device and cannot validate physical passkey prompts or native touch handles.

```sh
npm run typecheck
npm run lint
npm test
npx playwright install chromium webkit
npm run test:browser
```

`npm run build` compiles the Next.js app and `npm run start` serves it. Vercel Preview deployments use isolated note namespaces. Open `/?key=commenting-demo-v1&persist=1` on the generated Preview host to load the synthetic shared note. Keep real notes and production credentials out of Preview.

## License

Private project.
