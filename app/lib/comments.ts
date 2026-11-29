import { locate, quoteAt, type Anchor, type Location } from "./anchors";
import { drawStroke, parseImagePoint, parseMarkId, validateInkSize, type ImageOperation, type ImagePin, type ImageStroke } from "./image-review";
import { noteReviewImages } from "./note-review-images";

export type Message = { author: "You" | "Agent"; text: string; at: number };
export type Thread = {
  id: string;
  anchor: Anchor;
  image_pin?: ImagePin;
  created_rev: number;
  resolved: boolean;
  messages: Message[];
};
export type LocatedThread = Thread & { location: Location };
export type CommentOperation =
  | { action: "create"; start: number; end: number; text: string }
  | { action: "reply"; id: string; text: string }
  | { action: "resolve" | "reopen"; id: string }
  | ImageOperation;

export function locateThreads(
  content: string,
  threads: Thread[],
): LocatedThread[] {
  const images = threads.some(thread => thread.image_pin) ? noteReviewImages(content) : null;
  return threads.map(thread => {
    if (!thread.image_pin) return { ...thread, location: locate(content, thread.anchor) };
    const image = images?.get(thread.image_pin.image_id);
    return {
      ...thread,
      location: image
        ? { state: "attached", start: image.start, end: image.end, text: thread.image_pin.label }
        : { state: "outdated", text: null },
    };
  });
}

export function applyComments(
  content: string,
  threads: Thread[],
  operations: unknown,
  rev: number,
  author: Message["author"],
): Thread[] {
  return applyOperations(content, threads, operations, rev, author);
}

export function applyImageReview(
  content: string,
  threads: Thread[],
  strokes: ImageStroke[],
  operations: unknown,
  rev: number,
  author: Message["author"],
) {
  const ink = structuredClone(strokes);
  const comments = applyOperations(content, threads, operations, rev, author, ink);
  validateInkSize(ink);
  return { comments, ink };
}

/** Validate the entire batch before any write. */
function applyOperations(
  content: string,
  threads: Thread[],
  operations: unknown,
  rev: number,
  author: Message["author"],
  strokes?: ImageStroke[],
): Thread[] {
  if (
    !Array.isArray(operations) ||
    !operations.length ||
    operations.length > 50
  )
    throw new Error("Provide 1–50 operations");
  const next: Thread[] = structuredClone(threads);
  let images: ReturnType<typeof noteReviewImages> | undefined;
  for (const op of operations) {
    if (!op || typeof op !== "object") throw new Error("Invalid operation");
    if (op.action === "create" || op.action === "reply" || op.action === "pin") {
      if (
        typeof op.text !== "string" ||
        !op.text.trim() ||
        op.text.length > 4000
      )
        throw new Error("Comment text must be 1–4000 characters");
    }
    if (op.action === "draw" || op.action === "pin") {
      if (!strokes) throw new Error("Image review snapshot is required");
      images ??= noteReviewImages(content);
      const image = typeof op.image_id === "string" ? images.get(op.image_id) : undefined;
      if (!image) throw new Error("Image is not in this note");
      const id = parseMarkId(op.id);
      if (op.action === "draw") {
        drawStroke(strokes, id, op.image_id, op.points);
        continue;
      }
      const pin: ImagePin = { image_id: op.image_id, point: parseImagePoint(op.point), label: image.label };
      const text = op.text.trim();
      const existing = next.find(thread => thread.id === id);
      if (existing) {
        const saved = existing.image_pin;
        if (saved?.image_id !== pin.image_id || saved.point.x !== pin.point.x || saved.point.y !== pin.point.y ||
            existing.messages[0].text !== text || existing.messages[0].author !== author)
          throw new Error("Image mark ID already used");
        continue;
      }
      if (next.length >= 100) throw new Error("Maximum 100 threads per note");
      next.push({
        id,
        anchor: quoteAt(content, image.start, image.end),
        image_pin: pin,
        created_rev: rev,
        resolved: false,
        messages: [{ author, text, at: Date.now() }],
      });
    } else if (op.action === "create") {
      if (
        !Number.isInteger(op.start) ||
        !Number.isInteger(op.end) ||
        op.start < 0 ||
        op.end <= op.start ||
        op.end > content.length ||
        op.end - op.start > 8000
      )
        throw new Error("Invalid source selection (maximum 8000 characters)");
      if (next.length >= 100) throw new Error("Maximum 100 threads per note");
      const anchor = quoteAt(content, op.start, op.end);
      next.push({
        id: crypto.randomUUID(),
        anchor,
        created_rev: rev,
        resolved: false,
        messages: [{ author, text: op.text.trim(), at: Date.now() }],
      });
    } else {
      const thread = next.find((t) => t.id === op.id);
      if (!thread) throw new Error("Thread not found");
      if (op.action === "reply") {
        if (thread.messages.length >= 100)
          throw new Error("Maximum 100 messages per thread");
        thread.messages.push({ author, text: op.text.trim(), at: Date.now() });
      } else if (op.action === "resolve" || op.action === "reopen")
        thread.resolved = op.action === "resolve";
      else throw new Error("Unknown operation");
    }
  }
  if (new TextEncoder().encode(JSON.stringify(next)).length > 256 * 1024)
    throw new Error("Comments exceed 256 KiB limit");
  return next;
}
