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

## Paper and ink

Linen is the default paper for the reader, editor, Home, folders and embed documents. [Compare Cream with Linen](reading-review/linen-cream-callout.png) on the same synthetic note and see the new menu and toast in both modes. To use the original Cream paper, ink and comment marks, change `data-paper="linen"` to `data-paper="cream"` on the root element in `app/layout.tsx`.

| Role | CSS token | Light | Dark |
| --- | --- | --- | --- |
| Page | `--background` | #FAF8F5 | #1E1C1B |
| Filled UI | `--surface` | #F3EEE4 | #302821 |
| Ink | `--foreground` | #302925 | #F1EBE5 |
| Secondary ink | `--muted` | #665C55 | #BDB0A5 |
| Comment highlight | `--anchor-highlight` | #F5D9BC | #5B412E |
| Comment underline | `--anchor-rule` | #A85E29 | #E4AA71 |
| New or unread | `--accent-new` | #B04410 | #F0894A |
| Error or destructive action | `--danger` | #B91C1C | #F87171 |
| Primary action | `--slab` / `--on-slab` | #1F2A37 / #FBF8F2 | #2E4258 / #F3EEE4 |

Use `var(--surface)` or `bg-surface` wherever a control or panel needs a fill. This includes the rail and comment sheets, toolbars, menus, toasts, tooltips, the emoji picker, chips, secondary buttons, code blocks and image and embed controls. The surface keeps the original Cream in light mode. In dark mode its warmer brown lifts the controls off the page. The hover state adds a translucent layer of ink. A heavier outline and semibold label distinguish selected options and tags without changing the fill.

Slab still marks primary actions such as Save, selected text, active switches and drawing tools, and the comment count. A checked task uses ink with a contrasting tick. Reserve the orange accent for new or unread activity. Red identifies errors, destructive actions and the preview tag that distinguishes an isolated preview deployment from production.

`tests/browser/tokens.spec.ts` checks the rendered colours in both schemes. Ink contrast on the page is 13.48∶1 in light mode and 14.35∶1 in dark mode. It reaches 12.36∶1 and 12.24∶1 on the surface, and 10.57∶1 and 7.92∶1 on the highlight. Secondary ink, new activity and error text meet 4.5∶1 on both page and surface. The comment underline meets 3∶1 against the highlight.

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

The December 2026 reading review changed H1–H4, prose and code lines, and the toolbar height and rule. The token and surface fixtures record those changes in `source.review`. The subsequent paper review changed colours and selection strokes on controls and panels. The token, component, selection and surface fixtures document those overrides in `source.paperReview`. Preserve both sets of adjustments when refreshing the underlying Figma exports until the designs match.
