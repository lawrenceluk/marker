#!/usr/bin/env node
/**
 * Generates `app/tokens.css` from `design/tokens.json`.
 * Run with `--check` in CI to fail on drift.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tokensPath = path.join(root, "design", "tokens.json");
const outCssPath = path.join(root, "app", "tokens.css");

const raw = fs.readFileSync(tokensPath, "utf8");
const hash = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12);
const t = JSON.parse(raw);

const pct = (n) => `${Math.round(n * 100)}%`;

const css = `/* AUTO-GENERATED from design/tokens.json (sha256:${hash}). Do not edit directly; run \`node scripts/generate-tokens.mjs\`. */

:root {
  --background: ${t.colors.light.background};
  --surface: ${t.colors.light.surface};
  --foreground: ${t.colors.light.foreground};
  --muted: ${t.colors.light.muted};
  --anchor-highlight: ${t.colors.light.anchorHighlight};
  --anchor-rule: ${t.colors.light.anchorRule};
  /* Dividers and menu borders; derived so it follows both color schemes. */
  --hairline: color-mix(in srgb, var(--foreground) ${pct(t.colors.opacity.hairline)}, transparent); /* rule/hair */
  --rule-ink: var(--foreground); /* rule/ink: list top rules, popover edges, hover rules */
  /* Status ink and interaction states stay distinct on either paper. */
  --danger: ${t.colors.light.danger};
  --danger-surface: color-mix(in srgb, var(--danger) ${pct(t.colors.opacity.dangerSurface)}, var(--background));
  --surface-hover: color-mix(in srgb, var(--foreground) ${pct(t.colors.opacity.surfaceHoverLight)}, transparent);
  --code-foreground: var(--foreground);
  --accent-new: ${t.colors.light.accentNew}; /* new or unread only */
  --accent-soft: color-mix(in srgb, var(--accent-new) ${pct(t.colors.opacity.accentSoftLight)}, transparent);
  --slab: ${t.colors.light.slab}; /* slab/bg */
  --slab-hover: ${t.colors.light.slabHover};
  --on-slab: ${t.colors.light.onSlab}; /* 13.7:1 on --slab */
  --on-slab-muted: ${t.colors.light.onSlabMuted}; /* 8.2:1 on --slab */
  --focus-ring: var(--foreground);
  --scrim: ${t.colors.light.scrim}; /* behind bottom sheets */
  --lightbox: ${t.colors.light.lightbox}; /* behind the lightbox image */

  /* The same measure and page inset apply to the reader, editor, Home and folders. */
  --measure: ${t.spacing.measureRem}rem;
  --page-inset: ${t.spacing.pageInsetRem}rem;
  --column-width: min(var(--measure), 100% - 2 * var(--page-inset));
  --column-center: 50%;
  --prose-line: ${t.spacing.proseLineRem}rem; /* One ${t.spacing.proseLinePt}px body line sets the rhythm for Markdown blocks. */

  /* Motion (Figma "Foundations / Motion"). */
  --duration-quick: ${t.motion.durationQuickMs}ms;
  --duration-fast: ${t.motion.durationFastMs}ms;
  --ease-out: ${t.motion.easeOut};
  --ease-bounce: ${t.motion.easeBounce};
  --scale-press: ${t.motion.scalePress};
  --scale-small: ${t.motion.scaleSmall};
  --enter-y: ${t.motion.enterY}px;
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --scale-press: 1;
    --scale-small: 1;
    --enter-y: 0px;
  }
}

/*
 * Type scale (docs/typography.md). Every font size uses one of these steps;
 * Tailwind's other text-* steps are removed so off-scale sizes can't creep back.
 */
@theme {
  --text-*: initial;
${Object.entries(t.typography.scale)
  .map(
    ([step, spec]) =>
      `  --text-${step}: ${spec.rem}rem;\n  --text-${step}--line-height: ${spec.lineHeightRem}rem;`,
  )
  .join("\n")}
  --font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-sans-italic: var(--font-geist-italic), var(--font-sans);
  --font-mono: var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}

@theme inline {
  --color-background: var(--background);
  --color-surface: var(--surface);
  --color-foreground: var(--foreground);
  --color-hairline: var(--hairline);
  --color-muted: var(--muted);
  --color-danger: var(--danger);
  --color-danger-surface: var(--danger-surface);
  --color-rule-ink: var(--rule-ink);
  --color-accent-new: var(--accent-new);
  --color-accent-soft: var(--accent-soft);
  --color-slab: var(--slab);
  --color-slab-hover: var(--slab-hover);
  --color-on-slab: var(--on-slab);
  --color-on-slab-muted: var(--on-slab-muted);
  --color-focus-ring: var(--focus-ring);
  --color-scrim: var(--scrim);
  --color-lightbox: var(--lightbox);
}

@media (prefers-color-scheme: dark) {
  :root {
    --background: ${t.colors.dark.background};
    --surface: ${t.colors.dark.surface};
    --foreground: ${t.colors.dark.foreground};
    --muted: ${t.colors.dark.muted};
    --anchor-highlight: ${t.colors.dark.anchorHighlight};
    --anchor-rule: ${t.colors.dark.anchorRule};
    /* Red-400: 6.2:1 on the dark paper. */
    --danger: ${t.colors.dark.danger};
    --surface-hover: color-mix(in srgb, var(--foreground) ${pct(t.colors.opacity.surfaceHoverDark)}, transparent);
    --accent-new: ${t.colors.dark.accentNew}; /* 6.8:1 */
    --accent-soft: color-mix(in srgb, var(--accent-new) ${pct(t.colors.opacity.accentSoftDark)}, transparent);
    --slab: ${t.colors.dark.slab};
    --slab-hover: ${t.colors.dark.slabHover};
    --on-slab: ${t.colors.dark.onSlab}; /* 8.9:1 on --slab */
    --scrim: ${t.colors.dark.scrim};
    --lightbox: ${t.colors.dark.lightbox};
  }
}
`;

const checkOnly = process.argv.includes("--check");
if (checkOnly) {
  const existing = fs.existsSync(outCssPath) ? fs.readFileSync(outCssPath, "utf8") : "";
  if (existing !== css) {
    console.error("app/tokens.css is out of sync with design/tokens.json. Run: node scripts/generate-tokens.mjs");
    process.exit(1);
  }
  console.log(`app/tokens.css matches design/tokens.json (sha256:${hash})`);
} else {
  fs.writeFileSync(outCssPath, css);
  console.log(`Generated app/tokens.css (sha256:${hash})`);
}
