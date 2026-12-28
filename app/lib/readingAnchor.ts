/**
 * Preserves the reader's exact visible text position across width/reflow changes
 * (window resize, Focus toggle, sidebar show/hide, Stage Manager, rotation, comment rail,
 * and font-size changes).
 *
 * Strategy:
 * 1. Whenever the user scrolls (while not restoring), capture the first visible text
 *    anchor at the top of the viewport using `caretRangeFromPoint` / `caretPositionFromPoint`
 *    (with a block-element fallback), plus its exact sub-line pixel offset (`deltaY`).
 * 2. When `ResizeObserver` sees the reader's width change by >= 2px, suppress scroll
 *    animation and on the next animation frame scroll instantly so the same text sits
 *    at the exact same vertical offset — avoiding drift and animated jumps.
 */

export interface ReadingAnchor {
  node: Node | null;
  offset: number;
  block: Element | null;
  blockIndex: number;
  /** Viewport Y where the anchored text/block sat before reflow. */
  targetTop: number;
}

const PROBE_Y = 20;

export function captureReadingAnchor(root: Element): ReadingAnchor | null {
  if (typeof window === "undefined" || window.scrollY <= 2) return null;
  const rect = root.getBoundingClientRect();
  const probeX = Math.max(8, Math.min(window.innerWidth - 8, rect.left + Math.min(24, rect.width * 0.15)));

  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };

  for (const dy of [0, 12, 24, 36]) {
    const y = PROBE_Y + dy;
    let node: Node | null = null;
    let offset = 0;
    if (typeof doc.caretRangeFromPoint === "function") {
      const range = doc.caretRangeFromPoint(probeX, y);
      if (range && root.contains(range.startContainer)) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    } else if (typeof doc.caretPositionFromPoint === "function") {
      const pos = doc.caretPositionFromPoint(probeX, y);
      if (pos && root.contains(pos.offsetNode)) {
        node = pos.offsetNode;
        offset = pos.offset;
      }
    }

    if (node && node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0) {
      const r = document.createRange();
      const len = node.textContent?.length ?? 0;
      const clamped = Math.max(0, Math.min(offset, len));
      r.setStart(node, clamped);
      r.setEnd(node, Math.min(clamped + 1, len));
      const rRect = r.getBoundingClientRect();
      if (rRect.height > 0 || rRect.width > 0) {
        const block = (node.parentElement?.closest("p, h1, h2, h3, h4, li, blockquote, pre, table") ?? null);
        const blocks = Array.from(root.querySelectorAll("p, h1, h2, h3, h4, li, blockquote, pre, table"));
        return {
          node,
          offset: clamped,
          block,
          blockIndex: block ? blocks.indexOf(block) : -1,
          targetTop: rRect.top,
        };
      }
    }
  }

  // Fallback to first visible block element if top of viewport is an image/hr/gap.
  const blocks = Array.from(root.querySelectorAll("p, h1, h2, h3, h4, li, blockquote, pre, table, img, figure"));
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const br = b.getBoundingClientRect();
    if (br.bottom > PROBE_Y) {
      return { node: null, offset: 0, block: b, blockIndex: i, targetTop: br.top };
    }
  }
  return null;
}

export function measureAnchorTop(anchor: ReadingAnchor): number | null {
  if (anchor.node && anchor.node.isConnected) {
    try {
      const r = document.createRange();
      const len = anchor.node.textContent?.length ?? 0;
      const clamped = Math.max(0, Math.min(anchor.offset, len));
      r.setStart(anchor.node, clamped);
      r.setEnd(anchor.node, Math.min(clamped + 1, len));
      const rect = r.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) return rect.top;
    } catch {
      // Fall through to block fallback.
    }
  }
  if (anchor.block && anchor.block.isConnected) {
    return anchor.block.getBoundingClientRect().top;
  }
  return null;
}

export function computeRestoreDelta(currentTop: number, targetTop: number): number {
  const delta = currentTop - targetTop;
  return Math.abs(delta) < 1 ? 0 : Math.round(delta);
}

/**
 * Installs scroll-anchor capture + ResizeObserver reflow restoration on `root`.
 * Returns a cleanup function for React `useEffect`.
 */
export function installReadingAnchor(root: Element): () => void {
  const win = window as unknown as { __markerWebReadingAnchor?: boolean };
  win.__markerWebReadingAnchor = true;

  let anchor: ReadingAnchor | null = null;
  let lastWidth = Math.round(root.getBoundingClientRect().width);
  let restoring = false;
  let restoreRaf: number | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  function onScroll() {
    if (
      restoring ||
      restoreRaf !== null ||
      Math.abs(Math.round(root.getBoundingClientRect().width) - lastWidth) >= 2
    ) {
      return;
    }
    anchor = captureReadingAnchor(root);
  }

  function restore() {
    if (!anchor) return;
    const currentTop = measureAnchorTop(anchor);
    if (currentTop === null) return;
    const delta = computeRestoreDelta(currentTop, anchor.targetTop);
    if (delta === 0) return;

    const html = document.documentElement;
    const prevBehavior = html.style.scrollBehavior;
    html.style.scrollBehavior = "auto";
    restoring = true;
    window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
    html.style.scrollBehavior = prevBehavior;

    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      restoring = false;
      settleTimer = null;
    }, 120);
  }

  function checkWidthChange() {
    const w = Math.round(root.getBoundingClientRect().width);
    if (Math.abs(w - lastWidth) < 2) return;
    lastWidth = w;
    if (!anchor) return;
    if (restoreRaf !== null) cancelAnimationFrame(restoreRaf);
    restoreRaf = requestAnimationFrame(() => {
      restoreRaf = null;
      restore();
    });
  }

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(checkWidthChange) : null;
  ro?.observe(root);
  ro?.observe(document.documentElement);
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", checkWidthChange, { passive: true });

  return () => {
    win.__markerWebReadingAnchor = false;
    ro?.disconnect();
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", checkWidthChange);
    if (restoreRaf !== null) cancelAnimationFrame(restoreRaf);
    if (settleTimer) clearTimeout(settleTimer);
  };
}
