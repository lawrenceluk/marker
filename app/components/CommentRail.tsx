"use client";

import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { layoutRail, railThreads } from "../lib/comment-rail";
import { commentTop } from "../lib/comment-presentation";
import type { LocatedThread } from "../lib/comments";

type Props = {
  host: RefObject<HTMLElement | null>;
  dialog: RefObject<HTMLDialogElement | null>;
  actions: RefObject<HTMLElement | null>;
  threads: LocatedThread[];
  pending: boolean;
  activeId: string | null;
  onOpen: (id: string, rect: DOMRect) => void;
};

/** A quote may span multiple nodes, and a single mark can belong to several threads. */
function anchorTops(host: HTMLElement, origin: number) {
  const tops = new Map<string, number>();
  for (const element of host.querySelectorAll<HTMLElement>("[data-comments], [data-pin-thread]")) {
    const rect = element.getClientRects()[0];
    if (!rect) continue;
    const { comments, pinThread } = element.dataset;
    const top = rect.top - origin + (pinThread ? rect.height / 2 : 0);
    for (const id of pinThread ? [pinThread] : comments?.split(" ") ?? []) {
      if (!tops.has(id)) tops.set(id, top);
    }
  }
  return tops;
}

export function CommentRail({ host, dialog, actions, threads, pending, activeId, onOpen }: Props) {
  const rail = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const previews = useMemo(() => railThreads(threads), [threads]);

  // Disconnect observers during the commit, before they can measure removed
  // marks and clear the height needed by the incoming revision.
  useLayoutEffect(() => {
    // A revision change removes stale cards immediately. Keep the previous
    // height until the new request settles so a long rail doesn't snap to zero.
    if (pending) return;
    const column = host.current!, sheet = dialog.current!, controls = actions.current!, aside = rail.current!;
    const cards = Array.from(aside.querySelectorAll("button"));

    function place() {
      // CSS owns the breakpoint. Read all geometry before positioning anything.
      if (!aside.getClientRects().length) return;
      const origin = aside.getBoundingClientRect().top;
      const anchors = cards.length ? anchorTops(column, origin) : new Map<string, number>();
      const items = cards.flatMap(card => {
        const id = card.dataset.thread!;
        const anchor = anchors.get(id);
        return anchor === undefined ? [] : [{ id, anchor, height: card.getBoundingClientRect().height }];
      });
      const rest = layoutRail(items);
      let slot;
      if (sheet.open && sheet.hasAttribute("data-reader-thread")) {
        // Open where the preview would rest, even if another preview pushed it down.
        const resting = activeId ? rest.tops.get(activeId) : undefined;
        const preferred = resting === undefined ? parseFloat(sheet.style.getPropertyValue("--comment-y")) : origin + resting;
        const height = sheet.getBoundingClientRect().height;
        const top = commentTop(preferred, height);
        sheet.style.setProperty("--rail-y", `${top}px`);
        slot = { top: top - origin, bottom: top - origin + height };
      } else if (controls.childElementCount) {
        // Include shortcut tooltips and the expanded picker, even when they open upward.
        const boxes = Array.from(controls.querySelectorAll(":scope > *, .shortcut-tooltip"), el => el.getBoundingClientRect());
        slot = { top: Math.min(...boxes.map(b => b.top)) - origin, bottom: Math.max(...boxes.map(b => b.bottom)) - origin };
      }

      const { tops, height } = slot ? layoutRail(items.filter(item => item.id !== activeId), slot) : rest;
      for (const card of cards) {
        const top = tops.get(card.dataset.thread!);
        card.style.visibility = top === undefined || card.dataset.thread === activeId ? "hidden" : "visible";
        card.style.top = `${top ?? 0}px`;
      }
      // Let a long stack extend the page. Only observe the independent column and
      // card sizes, never the height that we just set.
      aside.style.height = `${Math.max(height, rest.height)}px`;
    }

    // The fixed selection picker can stay open while the document scrolls.
    function onScroll() {
      if (controls.childElementCount) place();
    }

    const sizes = new ResizeObserver(place);
    for (const element of [column, sheet, ...cards]) sizes.observe(element);
    const changes = new MutationObserver(place);
    // Image pins can arrive after decoding, without changing the image size.
    changes.observe(column, { childList: true, subtree: true });
    changes.observe(controls, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    place();
    // Native close cannot restore focus to the preview until it is visible again.
    if (!activeId && opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
    return () => {
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [host, dialog, actions, previews, activeId, pending]);

  return <aside ref={rail} className="comment-rail" aria-label="Open comments" aria-busy={pending}>
    {previews.map(thread => (
      <button type="button" key={thread.id} className="rail-card" data-thread={thread.id}
        onClick={event => {
          opener.current = event.currentTarget;
          onOpen(thread.id, event.currentTarget.getBoundingClientRect());
        }}>
        {thread.messages.slice(0, 2).map((message, index) => (
          <span key={index} className="rail-message">
            <span className="comment-author">{message.author}</span>
            <span className="comment-text">{message.text}</span>
          </span>
        ))}
        {thread.messages.length > 2 && <span className="rail-more">{thread.messages.length - 2} more</span>}
      </button>
    ))}
  </aside>;
}
