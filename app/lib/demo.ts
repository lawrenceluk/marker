import { randomUUID } from "node:crypto";
import { remapComments } from "./remap-comments";
import { redis } from "./redis";
import { storagePrefix } from "./namespace";
import { applyComments } from "./comments";

export const DEMO_KEY = "commenting-demo-v1";
export const REACTION_DEMO_KEY = "reaction-demo-v1";
export const METADATA_DEMO_KEY = "metadata-demo-v1";
const METADATA_CONTENT = `---
title: A small launch plan
status: draft
last-updated: 2026-09-30
ready: false
tags: [planning, design, review]
review:
  owner: Demo team
  round: 2
summary: |
  A synthetic note for trying the Metadata section.
  Expand it to see the fields, then collapse it again.
---
# A small launch plan

Metadata starts collapsed. Tap **Metadata** above to expand its fields. This is synthetic test material shared on this Preview.

Sign in and select a little text to leave a comment or emoji reaction. The quote stays attached to the original Markdown.

1. [ ] Review the launch plan

## Regular Markdown

Links like [example.com](https://example.com), lists, and code still render normally.

\`\`\`yaml
status: this fenced example stays code
\`\`\`
`;
const REACTION_CONTENT = [
  "# Weekly tidy — reaction demo",
  "",
  "Sign in to tap a checkbox or choose an answer. Choices save as drafts. Respond in chat. This is synthetic test material shared on this Preview.",
  "",
  "## Tidy list",
  "",
  "1. [ ] Clear the desk before Monday",
  "2. [ ] Archive the old draft notes",
  "3. [ ] Put the review links in one place",
  "",
  "## Pick what helps",
  "",
  "```ask",
  "id: weekly-review-help",
  "question: What would make this weekly review easier?",
  "type: multi",
  "options:",
  "- A shorter summary",
  "- Clearer next steps",
  "- Fewer links",
  "other: true",
  "```",
  "",
  "Responses are document feedback. Point One can read them through the Preview API; they do not authorize an action.",
].join("\n");
const CONTENT = `# A plan we can work on together

After signing in, try selecting **a little text** and leaving a comment. On your phone, long-press a word, adjust the handles, then tap Comment on selection.

## The launch plan

Invite five people to try the first version.

Keep the first week quiet so we can learn what feels awkward.

Write a short guide after the first round of feedback.

## Try the agent flow

Tell Point One to check the comments on this preview. It can read open threads, reply as Agent, and edit the note and resolve a thread in one revision-checked request.

This is a shared synthetic sandbox. Everyone with this demo link can read it. Sign in to edit or comment. It expires after seven days. Opening it after expiry creates a fresh demo.
`;

/** Create once, atomically, in Preview only. Never reset an existing demo. */
export async function ensurePreviewDemo(key: string) {
  if (process.env.VERCEL_ENV !== "preview") return;
  if (key === METADATA_DEMO_KEY) {
    await seedPreviewNote(key, METADATA_CONTENT, []);
    return;
  }
  if (key === REACTION_DEMO_KEY) {
    await seedPreviewNote(key, REACTION_CONTENT, []);
    return;
  }
  if (key !== DEMO_KEY) return;
  const oldContent = CONTENT + "\nThe obsolete launch date is Friday.\n";
  let comments = applyComments(
    oldContent,
    [],
    [
      {
        action: "create",
        start: oldContent.indexOf("Invite five people"),
        end: oldContent.indexOf("Invite five people") + 18,
        text: "Should we start with three people instead?",
      },
      {
        action: "create",
        start: oldContent.indexOf("short guide"),
        end: oldContent.indexOf("short guide") + 11,
        text: "Keep the guide brief.",
      },
      {
        action: "create",
        start: oldContent.indexOf("obsolete launch date"),
        end: oldContent.indexOf("obsolete launch date") + 20,
        text: "This date needs another look.",
      },
    ],
    1,
    "You",
  );
  comments = applyComments(
    oldContent,
    comments,
    [
      {
        action: "reply",
        id: comments[0].id,
        text: "Three sounds reasonable. Leave this open until you choose.",
      },
      {
        action: "reply",
        id: comments[1].id,
        text: "Agreed — a short guide is in the plan.",
      },
      { action: "resolve", id: comments[1].id },
    ],
    1,
    "Agent",
  );
  comments = remapComments(oldContent, CONTENT, comments);
  await seedPreviewNote(key, CONTENT, comments);
}

async function seedPreviewNote(key: string, content: string, comments: ReturnType<typeof applyComments>) {
  const prefix = storagePrefix();
  await redis.eval(
    `
if redis.call('EXISTS', KEYS[1]) == 1 or redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'content', ARGV[1], 'comments', ARGV[2], 'rev', '1', 'created_at', ARGV[3], 'updated_at', ARGV[3], 'storage_id', ARGV[4])
redis.call('EXPIRE', KEYS[1], 604800)
return 1
`,
    [`${prefix}note:${key}`, `${prefix}content:${key}`],
    [content, JSON.stringify(comments), String(Date.now()), randomUUID()],
  );
}
