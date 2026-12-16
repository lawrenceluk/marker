import { markdownExcerpt } from "./markdownPlainText";

/** Selections come from the Markdown body and can cut off a closing delimiter. */
export function plainQuote(source: string): string {
  return markdownExcerpt(source.replace(/^[ \t]*(?:>[ \t]*)+/gm, ""), 8000)
    .replace(/(^|\s)[*_~`\[]+(?=\S)/g, "$1")
    .replace(/[*_~`\]]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

type Rect = { left: number; right: number; top: number; bottom: number };

/** Clamp a rail thread or popover to the visible part of the page, including keyboard pans. */
export function commentTop(preferred: number, height: number) {
  const view = window.visualViewport;
  const start = view?.offsetTop ?? 0;
  const end = start + (view?.height ?? window.innerHeight);
  return Math.max(start + 8, Math.min(preferred, end - height - 12));
}

/** Desktop: beside the last line. Touch: fit both actions clear of every line. */
export function selectionBubble(
  rects: Rect[],
  width: number,
  height: number,
  touch = false,
  viewport = { left: 0, top: 0, right: width, bottom: height },
  safeAreaRight = 0,
) {
  const rect = rects
    .filter((r) => r.right > r.left && r.bottom > r.top)
    .sort((a, b) =>
      Math.abs(a.bottom - b.bottom) < 2
        ? b.right - a.right
        : b.bottom - a.bottom,
    )[0];
  if (!rect) return null;
  const size = touch ? 36 : 32,
    gap = touch ? 14 : 4;
  if (touch) {
    // Reserve the reaction bar / size chips too, so above-placement does not
    // push those controls back over the text when they open.
    const groupWidth = 208, groupHeight = 100;
    const bounds = viewport;
    const lines = rects.filter(r => r.right > r.left && r.bottom > r.top);
    const right = bounds.right - 16 - Math.max(0, safeAreaRight);
    const x = right - groupWidth;
    const bottom = Math.max(...lines.map(r => r.bottom));
    const top = Math.min(...lines.map(r => r.top));
    // Prefer below all selected text, away from iOS's native callout above.
    // Keep the right edge fixed; only vertical candidates may avoid selection.
    // Filter after clamping: clamping a bottom placement upward can cause overlap.
    const ys = [...new Set([
      bottom + gap, top - gap - groupHeight,
      ...lines.flatMap(r => [r.bottom + gap, r.top - gap - groupHeight]),
      bounds.bottom - groupHeight - 4, bounds.top + 4,
    ])];
    const candidates = ys.map(y => ({ x, y })).filter(p =>
      p.x >= bounds.left + 4 && p.x + groupWidth <= right &&
      p.y >= bounds.top + 4 && p.y + groupHeight <= bounds.bottom - 4 &&
      lines.every(r => p.x + groupWidth <= r.left - gap || p.x >= r.right + gap ||
        p.y + groupHeight <= r.top - gap || p.y >= r.bottom + gap),
    );
    // No safe space means no buttons, rather than covering the selection.
    return { size, candidates: candidates.map(p => {
      const above = p.y + groupHeight <= top - gap;
      return { x: p.x + groupWidth - (size * 2 + 4), y: above ? p.y + groupHeight - size : p.y, above };
    }) };
  }
  const y = Math.max(
    4,
    Math.min((rect.top + rect.bottom - size) / 2, height - size - 4),
  );
  const candidates = [
    { x: rect.right + gap, y },
    { x: rect.left - gap - size, y },
    {
      x: Math.max(4, Math.min(rect.right - size, width - size - 4)),
      y: Math.min(rect.bottom + (touch ? 20 : 4), height - size - 4),
    },
  ];
  return {
    size,
    candidates: candidates.filter(
      (p) => p.x >= 4 && p.x + size <= width - 4 && p.y >= 4,
    ),
  };
}

/** Leave rounding slack when revealing a long touch selection's final line. */
export function selectionRevealScroll(bottom: number, viewBottom: number): number {
  return Math.max(0, Math.ceil(bottom - (viewBottom - 126)));
}

/** Phones: the selection bar is 64px plus the safe area; keep a selection's end above it. */
export const SELECTION_BAR_CLEARANCE = 80;

/** Figma SelectionGroup: 48px tall; 209px is its widest state (−, +, comment, react). */
export const GROUP_HEIGHT = 48;
export const GROUP_MAX_WIDTH = 209;
const MARGIN_GAP = 16;

/**
 * Desktop selection actions sit in the right margin, level with the selection's last line, so
 * they never cover text. When the window is too narrow for the margin they sit just below the
 * selection's last line, ending at its right edge.
 */
export function marginSpot(rects: Rect[], columnRight: number, viewportWidth: number, viewportHeight: number) {
  const last = rects
    .filter(r => r.right > r.left && r.bottom > r.top)
    .sort((a, b) => Math.abs(a.bottom - b.bottom) < 2 ? b.right - a.right : b.bottom - a.bottom)[0];
  if (!last) return null;
  const clampY = (y: number) => Math.max(8, Math.min(y, viewportHeight - GROUP_HEIGHT - 8));
  if (columnRight + MARGIN_GAP + GROUP_MAX_WIDTH <= viewportWidth - 8)
    return { x: columnRight + MARGIN_GAP, y: clampY((last.top + last.bottom) / 2 - GROUP_HEIGHT / 2), margin: true };
  return { x: Math.max(8, Math.min(last.right - GROUP_MAX_WIDTH, viewportWidth - GROUP_MAX_WIDTH - 8)), y: clampY(last.bottom + 8), margin: false };
}
