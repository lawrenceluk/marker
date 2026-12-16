import type { LocatedThread } from "./comments";

type Preview = { id: string; anchor: number; height: number };
type Slot = { top: number; bottom: number };

const GAP = 16;

/** Use the same reading order for Tab and for previews sharing a line. */
export function railThreads(threads: readonly LocatedThread[]) {
  return threads.flatMap(thread => {
    if (thread.resolved || thread.location.state !== "attached") return [];
    const { x = 0, y = 0 } = thread.image_pin?.point ?? {};
    return [{ thread, start: thread.location.start, x, y }];
  }).sort((a, b) => a.start - b.start || a.y - b.y || a.x - b.x)
    .map(({ thread }) => thread);
}

/**
 * All distances are relative to the rail, including the slot reserved for a
 * selection or dialog. Start from the anchors every time so closing a thread
 * or shrinking an image can move the previews back up. Stable sort preserves
 * reading order for several highlights on the same line.
 */
export function layoutRail(previews: readonly Preview[], slot?: Slot) {
  const tops = new Map<string, number>();
  let height = 0;
  for (const { id, anchor, height: size } of [...previews].sort((a, b) => a.anchor - b.anchor)) {
    let top = Math.max(anchor, tops.size ? height + GAP : 0);
    if (slot && top < slot.bottom + GAP && top + size + GAP > slot.top) {
      top = slot.bottom + GAP;
    }
    tops.set(id, top);
    height = top + size;
  }
  return { tops, height };
}
