import type { Root, Element as HastElement, Text, RootContent } from "hast";
import type { LocatedThread } from "./comments";

/** Preserve source positions through rendering; formatting delimiters stay in the anchor. */
export function commentMarkup(source: string, comments: LocatedThread[]) {
  return () => (tree: Root) => {
    function walk(parent: Root | HastElement) {
      parent.children = parent.children.flatMap((node): RootContent[] => {
        if (node.type === "element") {
          walk(node);
          return [node];
        }
        if (node.type !== "text") return [node];
        const start = node.position?.start.offset,
          end = node.position?.end.offset;
        if (start === undefined || end === undefined) return [node];
        return sourceSegments(source, node.value, start, end).flatMap(
          (segment) => markSegment(segment),
        );
      });
    }
    function markSegment({ value, start, end, exact }: SourceSegment): HastElement[] {
      const intersecting = comments.filter(
        (t) =>
          !t.resolved &&
          t.location.state === "attached" &&
          t.location.start < end &&
          t.location.end > start,
      );
      const cuts = new Set([0, value.length]);
      if (exact)
        for (const t of intersecting)
          if (t.location.state === "attached") {
            cuts.add(Math.max(0, t.location.start - start));
            cuts.add(Math.min(value.length, t.location.end - start));
          }
      const points = [...cuts].sort((a, b) => a - b);
      return points.slice(0, -1).map((from, index): HastElement => {
        const to = points[index + 1];
        const rawStart = exact ? start + from : start,
          rawEnd = exact ? start + to : end;
        const ids = intersecting
          .filter(
            (t) =>
              t.location.state === "attached" &&
              t.location.start < rawEnd &&
              t.location.end > rawStart,
          )
          .map((t) => t.id);
        return {
          type: "element",
          tagName: ids.length ? "mark" : "span",
          properties: {
            "data-source-start": rawStart,
            "data-source-end": rawEnd,
            "data-source-exact": String(exact),
            ...(ids.length ? { "data-comments": ids.join(" ") } : {}),
          },
          children: [
            { type: "text", value: value.slice(from, to) } as Text,
          ],
        };
      });
    }
    walk(tree);
  };
}

type SourceSegment = { value: string; start: number; end: number; exact: boolean };

/**
 * Container syntax inside a multi-line text node (`> ` in block quotes, list continuation indent)
 * and trailing line whitespace are dropped from the rendered value, so the node as a whole is not
 * a verbatim source slice. Split it into lines that each are, joined by inexact line breaks that
 * span the dropped syntax, keeping partial selections mappable.
 */
export function sourceSegments(source: string, value: string, start: number, end: number): SourceSegment[] {
  if (source.slice(start, end) === value) return [{ value, start, end, exact: true }];
  const whole = [{ value, start, end, exact: false }];
  const lines = value.split("\n");
  if (lines.length < 2) return whole;
  const segments: SourceSegment[] = [];
  let at = start;
  for (const [index, line] of lines.entries()) {
    const text = index < lines.length - 1 ? line.replace(/\r$/, "") : line;
    if (!source.startsWith(text, at)) return whole;
    if (text) segments.push({ value: text, start: at, end: at + text.length, exact: true });
    at += text.length;
    if (index === lines.length - 1) break;
    const lineEnd = /^[ \t]*\r?\n/.exec(source.slice(at, end));
    if (!lineEnd) return whole;
    const breakStart = at;
    at += lineEnd[0].length;
    const next = lines[index + 1].replace(/\r$/, "");
    while (at < end && !source.startsWith(next, at) && /[ \t>]/.test(source[at])) at++;
    const rendered = line.slice(text.length) + "\n";
    segments.push({ value: rendered, start: breakStart, end: at, exact: source.slice(breakStart, at) === rendered });
  }
  return at === end ? segments : whole;
}

export function sourceSelection(
  root: HTMLElement,
): { start: number; end: number } | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  function offset(node: Node, at: number): number | null {
    const element = (
      node.nodeType === Node.ELEMENT_NODE
        ? (node as Element)
        : node.parentElement
    ) as HTMLElement | null;
    const span = element?.closest<HTMLElement>("[data-source-start]");
    if (!span || !root.contains(span)) return null;
    const prefix = document.createRange();
    prefix.selectNodeContents(span);
    prefix.setEnd(node, at);
    const renderedOffset = prefix.toString().length;
    if (span.dataset.sourceExact === "true")
      return Number(span.dataset.sourceStart) + renderedOffset;
    if (renderedOffset === 0) return Number(span.dataset.sourceStart);
    if (renderedOffset === span.textContent?.length)
      return Number(span.dataset.sourceEnd);
    return null; // Partial selection through decoded entities/escapes needs a richer source map.
  }
  const start = offset(range.startContainer, range.startOffset),
    end = offset(range.endContainer, range.endOffset);
  return start === null || end === null || end <= start ? null : { start, end };
}

function sourceCaret(root: HTMLElement, x: number, y: number) {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset;
  if (!node || offset === undefined) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  const span = element?.closest<HTMLElement>("[data-source-start]");
  return span && root.contains(span) ? { node, offset, span } : null;
}

/** Map a tap on rendered text to a raw source position without splitting a link or entity. */
export function tapSourceOffset(root: HTMLElement, x: number, y: number, source: string): number | null {
  const caret = sourceCaret(root, x, y);
  if (!caret) return null;
  const { offset, span } = caret;
  const start = Number(span.dataset.sourceStart), end = Number(span.dataset.sourceEnd);
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return null;
  const rendered = Math.min(offset, span.textContent?.length ?? offset);
  if (span.dataset.sourceExact === "true") return Math.min(end - 1, start + rendered);
  const raw = source.slice(start, end);
  const link = raw.match(/^\[([^\]]+)\]\([^)]+\)$/u);
  if (link && link[1] === span.textContent) return Math.min(end - 1, start + 1 + rendered);
  return start;
}

function sourceRange(root: HTMLElement, start: number, end: number): Range | null {
  const spans = [...root.querySelectorAll<HTMLElement>("[data-source-start]")];
  const first = spans.find(span => Number(span.dataset.sourceEnd) > start && Number(span.dataset.sourceStart) < end);
  const last = spans.findLast(span => Number(span.dataset.sourceEnd) > start && Number(span.dataset.sourceStart) < end);
  if (!first?.firstChild || !last?.firstChild) return null;
  const range = document.createRange();
  const firstOffset = first.dataset.sourceExact === "true"
    ? Math.max(0, Math.min(first.firstChild.textContent?.length ?? 0, start - Number(first.dataset.sourceStart))) : 0;
  const lastOffset = last.dataset.sourceExact === "true"
    ? Math.max(0, Math.min(last.firstChild.textContent?.length ?? 0, end - Number(last.dataset.sourceStart)))
    : last.firstChild.textContent?.length ?? 0;
  range.setStart(first.firstChild, firstOffset);
  range.setEnd(last.firstChild, lastOffset);
  return range;
}

// The nearest insertion point can sit after the pressed glyph. Check the geometry
// on both sides of that boundary before deciding the user pressed whitespace.
function pressedTextOffset(node: Node, offset: number, x: number, y: number): number | null {
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const length = node.textContent?.length ?? 0;
  const range = document.createRange();
  for (const at of [offset, offset - 1]) {
    if (at < 0 || at >= length) continue;
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    if ([...range.getClientRects()].some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom))
      return at;
  }
  return null;
}

export const COMMENT_BLOCK = ".prose :is(p, h1, h2, h3, h4, h5, h6, li, td, th, pre)";

const wordBoundary = "a, br, button, input, textarea, select, img, [role='button'], [role='img'], .note-embed";

/** Anchor to the rendered word across inline Markdown, or to the pressed block's text. */
export function commentAnchorAtPoint(block: HTMLElement, target: Element, x: number, y: number, source: string) {
  const parts = [...block.querySelectorAll<HTMLElement>(`[data-source-start], ${wordBoundary}`)];
  function anchor(start: number, end: number) {
    if (start < 0 || end <= start || end > source.length || end - start > 8000) return null;
    const text = sourceRange(block, start, end)?.toString().replace(/\s+/gu, " ").trim();
    return text ? { start, end, text } : null;
  }

  const caret = sourceCaret(block, x, y);
  if (caret && caret.span.contains(target)) {
    const glyph = pressedTextOffset(caret.node, caret.offset, x, y);
    if (glyph !== null && typeof Intl.Segmenter === "function") {
      // Segment what the reader sees. Markdown delimiters can split a rendered word
      // between source spans, and separate source spans may contain just a space.
      let rendered = "";
      let pressed = -1;
      let previousEnd: number | undefined;
      const segments = [];
      for (const span of parts) {
        if (span.closest(COMMENT_BLOCK) !== block) continue;
        if (span.dataset.sourceStart === undefined) {
          rendered += "\n";
          continue;
        }
        if (span.closest(wordBoundary)) continue;
        const rawStart = Number(span.dataset.sourceStart);
        if (previousEnd !== undefined && source.slice(previousEnd, rawStart).includes("\n")) rendered += "\n";
        previousEnd = Number(span.dataset.sourceEnd);
        const start = rendered.length;
        if (span === caret.span) pressed = start + glyph;
        rendered += span.textContent ?? "";
        segments.push({ span, start, end: rendered.length });
      }
      const word = new Intl.Segmenter(undefined, { granularity: "word" }).segment(rendered).containing(pressed);
      if (word?.segment.trim()) {
        const part = word.isWordLike
          ? word
          : new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(rendered).containing(pressed)!;
        const end = part.index + part.segment.length;
        const first = segments.find(segment => segment.end > part.index)!;
        const last = segments.find(segment => segment.end >= end)!;
        const startExact = first.span.dataset.sourceExact === "true";
        const endExact = last.span.dataset.sourceExact === "true";
        // The endpoints of decoded spans are known, even when their internal offsets are not.
        if ((startExact || part.index === first.start) && (endExact || end === last.end)) {
          return anchor(
            Number(first.span.dataset.sourceStart) + (startExact ? part.index - first.start : 0),
            endExact ? Number(last.span.dataset.sourceStart) + end - last.start : Number(last.span.dataset.sourceEnd),
          );
        }
      }
    }
  }

  const textSpans = parts.filter(span => span.dataset.sourceStart !== undefined && span.textContent?.trim());
  const first = textSpans[0], last = textSpans.at(-1);
  return first && last ? anchor(Number(first.dataset.sourceStart), Number(last.dataset.sourceEnd)) : null;
}

/** Render a raw anchor as the live native selection used by the comment composer. */
export function selectSourceRange(root: HTMLElement, start: number, end: number): Range | null {
  const range = sourceRange(root, start, end);
  if (!range) return null;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return range;
}
