# Typography

Marker uses Geist for all UI and prose and Geist Mono for code, keys, the editor and
metadata. Tokens live in `app/globals.css`; Tailwind utilities (`text-sm`,
`font-mono`, …) read the same tokens.

## Families

| Token | Stack | Use |
| --- | --- | --- |
| `--font-sans` | Geist, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif | Everything by default |
| `--font-sans-italic` | Geist Italic, then `--font-sans` | `em`, `i`, `cite`, blockquotes |
| `--font-mono` | Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace | Code, keys, editor, metadata |

Geist upright and Geist Mono come from `next/font/google`, which has no italic.
The italic is the variable `Geist-Italic[wght]` face from the `geist` package,
loaded on demand, so italics are never synthesised. The OG image (`/og`) uses the
same package's `Geist-Regular.ttf`.

## Scale

One rem scale. Tailwind's other `text-*` steps are removed, so a size outside
this table won't compile to a utility.

| Token | Size | Line height |
| --- | --- | --- |
| `--text-2xs` | 10px | 14px |
| `--text-xs` | 12px | 16px |
| `--text-sm` | 14px | 20px |
| `--text-base` | 16px | 24px |
| `--text-lg` | 20px | 28px |
| `--text-xl` | 24px | 32px |
| `--text-2xl` | 32px | 40px |

The comment-count badge is the only use of `2xs`. Single-line UI uses the token line height. Prose uses `--prose-line` (1.625rem, normally 26px) and the editor shares that line height. Weights are 400, 500, 600 and 700. Text keeps its natural spacing and case.

## Reading column

Home, folders, the reader and the editor share `.note-shell`. The measure is 37.5rem (600px, about 82 characters of 16px Geist), with 1rem insets on a phone. Below 1120px the column centres. From 1120px the left inset grows with the viewport from 2.5rem to 6rem and the [comment rail](commenting-design.md#comment-rail) occupies the right gutter. The reading edge stays put when the comment count changes. The update nudge and toasts centre on the column.

The first toolbar icon lines up with the text. Its 20px glyph sits 14px inside a 48px target. The toolbar starts 24px from the top, spans one row and has no bottom rule.

Playwright captured the same synthetic note before (`b86c8f7`) and after the change. The two highlights in the first line share a vertical anchor on desktop. The second preview moves down to clear the first.

| View | Before | After |
| --- | --- | --- |
| Chromium, 1440 × 900 | [Note](reading-review/before-desktop-top.png) · [Thread](reading-review/before-desktop-thread.png) | [Note](reading-review/after-desktop-top.png) · [Thread](reading-review/after-desktop-thread.png) |
| Touch WebKit, 430 × 932 | [Note](reading-review/before-mobile-top.png) · [Thread](reading-review/before-mobile-thread.png) | [Note](reading-review/after-mobile-top.png) · [Thread](reading-review/after-mobile-thread.png) |

## Heading hierarchy

Home and folder titles share the note title style. Headings balance across lines.

| Level | Size / line height | Weight |
| --- | --- | --- |
| H1 · page title | 24 / 32 | 700 |
| H2 | 20 / 28 | 600 |
| H3 | 16 / 26 | 600 |
| H4 · H5 · H6 | 14 / 20 | 600 |

Paragraphs are ¾ of a line apart. Allow 1½ lines above a section, one above a subsection, ½ between adjacent headings and ¼ between list items. The first heading sits one line below the toolbar or byline. Lists use muted markers. Quotes have a 1px ink rule. Tables, code blocks, embeds and choice questions have one line of space on each side. Code blocks use square corners and 14/22 Geist Mono, with space above the first line on touch screens for Copy.

Links use `--foreground` with a 1px underline at a fixed 0.2em offset. On hover the underline grows down to 2px without moving the text.

## Colour tokens used by text

The palette is paper and ink (Figma "Foundations / Color"). Full list in
`app/globals.css`; the ones text sits on or uses:

| Token | Light | Dark | Contrast on paper (light / dark) |
| --- | --- | --- | --- |
| `--background` (paper) | #f3eee4 | #1e1b18 | |
| `--foreground` (ink) | #2a2520 | #ede6da | 13.1 / 13.8 |
| `--muted` | #6b6256 | #a89e8f | 5.2 / 6.5 |
| `--accent-new` | #b04410 | #f0894a | 4.9 / 6.8 |
| `--danger` | #b91c1c (red-700) | #f87171 (red-400) | 5.6 / 6.2 |
| `--danger-surface` | 8% `--danger` on paper | 8% `--danger` on paper | |
| `--code-background` / `--code-foreground` | 6% ink / ink | 7% ink / ink | 11.8 / 11.7 |
| `--slab` / `--on-slab` / `--on-slab-muted` | #1f2a37 / #fbf8f2 / #c9c2b5 | #2e4258 / #f3eee4 / #c9c2b5 | 13.7 / 8.9 on the slab |

`--accent-new` means "new or unread" and nothing else: not links, not
selection, not decoration. `--danger` is for errors, the armed second tap of
a destructive action, and one exception: the "preview" tag (Figma Tag
Kind=Preview), which marks a Vercel preview deployment whose notes are
separate from production. Both stay above 4.5:1 on paper.

## Slab vs paper

Slab is what is chosen right now, and the one thing to do with it (Figma
Foundations, "Slab vs paper"). Chosen: a selected tag, a switch that is on,
selected note text. Primary: one per context, such as Save in the editor,
Open on a folder, and the actions on the current selection, which are the
only next step. Everything else is paper: the page, the header and its icons,
menus, popovers, sheets, tooltips, Cancel and secondary buttons. For a new
element, ask whether it is the chosen thing or the one thing to do with it;
if not, it is paper.

## Labels

The interface doesn't explain itself in words a reader can do without
(Figma Screens (new), "Labels — with / without"). Sort options carry no
"Sort" label (it stays the accessible name), row dates carry no "Updated" or
"Created" (the selected sort says which), ask blocks carry no "Choose one"
and no save status (screen readers still hear it; only a failure shows),
and the editor bar carries no status line (Save's tooltip shows the
shortcut). Labels that carry information stay, such as "Expires".

Front matter reads in the byline (Figma BylineMetadata,
`app/lib/metadataSummary.ts`): the first three short single-line string
values inline in Mono/Meta, then "N more", which opens every field as a
key/value list with nested keys flattened to dotted paths. Malformed YAML
opens as the original text under "metadata".

On preview deployments a red "preview" tag sits in every page header in
place of the old banner.

## Tables

Figma’s `TableRow` and `TableRecord` components define the two layouts.

- Tables use tabular figures, a 1px ink rule across the top and a hairline under each row. Cells align at the top, with 16px between columns or 12px on phones. There are no vertical rules or header fills.
- Each `.prose-table` wrapper is a size container. Below the full 37.5rem measure it takes the phone density (UI/Small headers, UI/Small Relaxed cells).
- A **prose table** stacks below the same threshold. The first cell becomes a record heading, with each other cell under its column name (Mono/Meta, muted). A table qualifies when it has three or more columns and any body cell runs past 60 characters (`app/lib/tableShape.ts`). Short-value grids remain grids.
- Wide grids scroll inside their own frame. The right edge fades while more content is available and reaches the screen edge on a phone. Links break only when a word cannot fit and never hyphenate.
- Use grids for comparisons of short values. If cells need whole sentences, the agent brief recommends a list of items with bold leads.

Scroll arrows fade while the page moves wherever the controls could cover content. They stay hidden over a table or comment preview until it clears the controls.

## Checking against Figma

`tests/browser/figma-eval.spec.ts` grades the running app against `tests/fixtures/figma-tokens.json`. It checks light and dark colours composited over paper, motion values and each prose style’s size, exact line height, weight, family and underline. `figma-surfaces.spec.ts` checks the toolbar and other controls. Both require 100% and attach the graded table to the report.

The December 2026 reading review changes H1–H4, the prose and code lines, and the toolbar height and rule. The two fixtures record these approved adjustments in `source.review`. Preserve them when refreshing the underlying Figma exports until Foundations and Header match. The other styles, motion and colour targets still come from the exports.
