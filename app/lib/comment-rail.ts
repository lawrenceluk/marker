type Preview = { id: string; anchor: number; height: number };
type Slot = { top: number; bottom: number };

const GAP = 16;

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
