"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronUp, ChevronDown } from "lucide-react";
import { installReadingAnchor } from "../lib/readingAnchor";
import { ToolbarTooltip } from "./ToolbarButton";

const SETTLE_MS = 700;

export function ScrollActions() {
  const actions = useRef<HTMLDivElement>(null);
  const [isAtTop, setIsAtTop] = useState(true);
  const [isAtBottom, setIsAtBottom] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const controls = actions.current!;
    const reader = controls.closest(".note-body")!;
    // Read-only links have the same scroll controls without an editing rail.
    const rail = reader.querySelector(".comment-rail");
    let settle: ReturnType<typeof setTimeout> | undefined;
    let canOverlap = false;

    function updateEnds() {
      setIsAtTop(window.scrollY < 10);
      setIsAtBottom(document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 10);
    }

    // Only inspect individual tables and cards when the layout changes or
    // scrolling settles. Use real bounds so zoom and the rail work alike.
    function measure() {
      updateEnds();
      const box = controls.getBoundingClientRect();
      canOverlap = Math.max(reader.getBoundingClientRect().right, rail?.getBoundingClientRect().right ?? 0) > box.left;
      if (settle) return;
      setHidden(canOverlap && Array.from(reader.querySelectorAll(".prose-table, .rail-card")).some(element => {
        const rect = element.getBoundingClientRect();
        return rect.right > box.left && rect.left < box.right && rect.top < box.bottom && rect.bottom > box.top
          && getComputedStyle(element).visibility === "visible";
      }));
    }

    function handleScroll() {
      updateEnds();
      if (!canOverlap) return;
      setHidden(true);
      clearTimeout(settle);
      settle = setTimeout(() => {
        settle = undefined;
        measure();
      }, SETTLE_MS);
    }

    measure();
    const prose = reader.querySelector(".prose") ?? reader;
    const stopReadingAnchor = installReadingAnchor(prose);
    const sizes = new ResizeObserver(measure);
    for (const element of [controls, reader, document.body]) sizes.observe(element);
    if (rail) sizes.observe(rail);
    // Closing a thread can restore a card under an arrow without resizing the rail.
    const previews = new MutationObserver(measure);
    if (rail) previews.observe(rail, { subtree: true, childList: true, attributeFilter: ["style"] });
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      stopReadingAnchor();
      sizes.disconnect();
      previews.disconnect();
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", measure);
      clearTimeout(settle);
    };
  }, []);

  function scrollToTop() {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function scrollToBottom() {
    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: "smooth",
    });
  }

  const visible = !(isAtTop && isAtBottom) && !hidden;
  return (
    <div
      ref={actions}
      inert={!visible}
      className={`scroll-actions fixed bottom-6 right-6 z-50 flex flex-col gap-2 transition-opacity duration-300 ${
        visible ? "opacity-100" : "opacity-0 pointer-events-none"
      }`}
    >
      {!isAtTop && (
        <button
          onClick={scrollToTop}
          className="group relative grid size-12 cursor-pointer place-items-center rounded-full bg-surface text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-focus-ring"
          aria-label="Scroll to top"
        >
          <ChevronUp size={20} />
          <ToolbarTooltip label="Scroll to top" placement="above" align="end" />
        </button>
      )}
      {!isAtBottom && (
        <button
          onClick={scrollToBottom}
          className="group relative grid size-12 cursor-pointer place-items-center rounded-full bg-surface text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-focus-ring"
          aria-label="Scroll to bottom"
        >
          <ChevronDown size={20} />
          <ToolbarTooltip label="Scroll to bottom" placement="above" align="end" />
        </button>
      )}
    </div>
  );
}
