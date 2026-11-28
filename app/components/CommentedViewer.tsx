"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Check, MessageCircle, Highlighter, MessageSquarePlus, Minus, Plus, RotateCcw, Search, Send, SmilePlus, X } from "lucide-react";
import dynamic from "next/dynamic";

import { ContentViewer, type ResponseChange } from "./ContentViewer";
import { ToolbarButton, toolbarButtonClass } from "./ToolbarButton";
import { closeMenu } from "./ToolbarMenu";
import { SelectionActionButton } from "./SelectionActionButton";
import { GROUP_HEIGHT, SELECTION_BAR_CLEARANCE, marginSpot, plainQuote, selectionBubble, selectionRevealScroll } from "../lib/comment-presentation";
import { COMMENT_BLOCK, commentAnchorAtPoint, selectSourceRange, sourceSelection, tapSourceOffset } from "../lib/comment-markup";
import { adjacentSizeCandidate, heuristicRanking, tapCandidates, tapContext, type TapCandidate } from "../lib/tap-select";
import type { CommentOperation, LocatedThread } from "../lib/comments";
import type { DisplayFrontMatter } from "../lib/frontmatterBody";
import { reactionBlocksFromMarkdown, type ResponseEntry } from "../lib/reactionBlocks";
import { DEFAULT_EMOJI } from "../lib/emoji-suggestions";
import { apiErrorMessage, isNoteSwitchedResponse, readJsonSafe } from "../lib/noteClient";
import { useNoteSession } from "./NoteSession";
import type { InkSnapshot } from "./InkLayer";

// Loaded only when a note has ink or draw mode is turned on, so plain notes ship no ink code.
const InkLayer = dynamic(() => import("./InkLayer"), { ssr: false });
const NoteEmojiPicker = dynamic(() => import("./NoteEmojiPicker"), {
  ssr: false,
  loading: () => <p role="status" className="text-muted">Loading emoji…</p>,
});

type Snapshot = {
  rev: number;
  content: string;
  comments: LocatedThread[];
  responses: ResponseEntry[];
  front_matter?: DisplayFrontMatter | null;
};
type RankAnswer = { ranking: number[]; emojis?: string[]; suggested?: boolean };
type AutoSelection = { candidates: TapCandidate[]; ranking: number[]; index: number; requestId: number };
type CommentAnchor = { start: number; end: number; text: string };
type Selection = CommentAnchor & { x: number; y: number };
const COMMENT_HOLD_MS = 500;
const COMMENT_HOLD_SLOP = 10;
const INTERACTIVE = "a, button, input, textarea, select, label, [contenteditable], [role='button']";
/** Regions that own their taps; React events from the portaled lightbox still bubble here. */
const TAP_IGNORE = ".note-image, .note-image-placeholder, .note-lightbox, .note-embed, .note-embed-dialog";
export function CommentedViewer({
  content,
  markdown,
  rev,
  initialResponses,
  onChange,
  onRevision,
  onComposingChange,
  toolbar,
}: {
  content: string;
  markdown: string;
  rev: number;
  initialResponses: ResponseEntry[];
  onChange: (content: string, rev: number, responses: ResponseEntry[], frontMatter?: DisplayFrontMatter | null) => Promise<void>;
  onRevision: (rev: number) => void;
  onComposingChange: (composing: boolean) => void;
  toolbar: (commentsButton: ReactNode, drawItem?: ReactNode) => ReactNode;
}) {
  const { noteFetch } = useNoteSession();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionStart = selection?.start;
  const selectionEnd = selection?.end;
  const [suggestedEmojis, setSuggestedEmojis] = useState(DEFAULT_EMOJI);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [visualBottom, setVisualBottom] = useState(0);
  const emojiOpenRef = useRef(false);
  const emojiSuggestionKey = useRef("");
  const autoSelection = useRef<AutoSelection | null>(null);
  const tapRequest = useRef(0);
  const rankAbort = useRef<AbortController | null>(null);
  const pendingTap = useRef(false);
  const suppressDoubleClick = useRef(false);
  const lastTouchTap = useRef<{ at: number; x: number; y: number; scrollX: number; scrollY: number } | null>(null);
  const [pending, setPending] = useState<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [reactionDrafts, setReactionDrafts] = useState<Record<string, ResponseChange>>({});
  const [reactionBusy, setReactionBusy] = useState(false);
  const [reactionError, setReactionError] = useState("");
  const [reactionTextFocused, setReactionTextFocused] = useState(false);
  const reactionSaveDelay = useRef(0);
  const readVersion = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [ink, setInk] = useState<InkSnapshot | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heldComment = useRef<{ anchor: CommentAnchor; content: string } | null>(null);
  const restoredHoldSelection = useRef<CommentAnchor | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const threads = snapshot?.rev === rev ? snapshot.comments : [];
  const thread = threads.find((t) => t.id === active);
  const openCount = threads.filter((t) => !t.resolved).length;
  const blocks = useMemo(() => reactionBlocksFromMarkdown(markdown), [markdown]);
  const visibleResponses = snapshot?.rev === rev ? snapshot.responses : initialResponses;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const version = ++readVersion.current;
      try {
        const response = await noteFetch("/api/comments?status=all", {
          cache: "no-store",
          signal,
        });
        const data = await readJsonSafe(response);
        if (isNoteSwitchedResponse(response.status, data)) return;
        if (!response.ok) throw new Error(apiErrorMessage(data, "Couldn't load comments."));
        if (signal?.aborted || version !== readVersion.current) return;
        if (typeof data.rev === "number" && data.rev !== rev) {
          onRevision(data.rev); // Keep the viewed document until an explicit refresh.
          return;
        }
        setSnapshot(data as Snapshot);
        setError("");
        setReactionError("");
      } catch (e) {
        if (!signal?.aborted && version === readVersion.current)
          setError((e as Error).message);
      }
    },
    [rev, onRevision, noteFetch],
  );
  useEffect(() => {
    onComposingChange(active !== null || reactionTextFocused);
    return () => onComposingChange(false);
  }, [active, reactionTextFocused, onComposingChange]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, rev]);
  useEffect(() => {
    // Ink has its own ink_rev; re-read it when the content changes so anchors re-locate.
    const controller = new AbortController();
    void noteFetch("/api/annotations", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const data = await readJsonSafe(response);
        if (!controller.signal.aborted && response.ok && Array.isArray(data.strokes)) {
          const next = { ink_rev: data.ink_rev as number, strokes: data.strokes as InkSnapshot["strokes"] };
          // A save can commit while this GET is in flight; never step back to an older ink_rev.
          // (Equal revs keep local optimistic strokes; the layer re-locates against current content.)
          setInk(prev => prev && prev.ink_rev >= next.ink_rev ? prev : next);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [noteFetch, rev]);

  useEffect(() => {
    if (active || selectionStart === undefined || selectionEnd === undefined) return;
    const key = `${rev}:${selectionStart}:${selectionEnd}`;
    if (emojiSuggestionKey.current === key) return;
    emojiSuggestionKey.current = key;
    setSuggestedEmojis(DEFAULT_EMOJI);
    const controller = new AbortController();
    let finished = false;
    void fetch("/api/emoji-suggest", {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ selection: content.slice(selectionStart, selectionEnd), context: tapContext(content, selectionStart) }),
      signal: controller.signal,
    }).then(response => response.ok ? response.json() : null).then(data => {
      if (!controller.signal.aborted && emojiSuggestionKey.current === key &&
        Array.isArray(data?.emojis) && data.emojis.length === 3 && data.emojis.every((emoji: unknown) => typeof emoji === "string"))
        setSuggestedEmojis(data.emojis);
    }).catch(() => {}).finally(() => { finished = true; });
    return () => {
      controller.abort();
      if (!finished && emojiSuggestionKey.current === key) emojiSuggestionKey.current = "";
    };
  }, [active, selectionStart, selectionEnd, content, rev]);

  const holdDocument = useEffectEvent(() => drawing ? null : { rev, content });
  const openHeldComment = useEffectEvent((anchor: CommentAnchor, x: number, y: number) => {
    open("new", { left: x, bottom: y }, anchor);
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let restoredViewportTimer: ReturnType<typeof setTimeout> | undefined;
    let wheelScroll: { y: number; direction: number; at: number } | null = null;
    let frame = 0;
    let revealUntil = 0;
    let shown: { start: number; end: number } | null = null;
    let held = false;
    let keyHeld = false;
    let touch = window.matchMedia("(pointer: coarse)").matches;
    let hold: {
      block: HTMLElement;
      target: Element;
      anchor: CommentAnchor;
      touch: Touch;
      startedAt: number;
      note: { rev: number; content: string };
    } | null = null;
    function clearHold() {
      hold?.block.classList.remove("comment-hold");
      hold = null;
    }
    function moved(press: Touch, current: Touch) {
      return Math.hypot(press.clientX - current.clientX, press.clientY - current.clientY) > COMMENT_HOLD_SLOP;
    }
    function suppressNativeHold(event: Event) {
      if (hold && event.target instanceof Node && hold.block.contains(event.target)) event.preventDefault();
    }
    function hitTesting(enabled: boolean) {
      document.querySelectorAll<HTMLElement>(".comment-selection, .emoji-selection").forEach(button => {
        button.style.pointerEvents = enabled ? "" : "none";
      });
    }
    function hide() {
      rankAbort.current?.abort();
      rankAbort.current = null;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      frame = 0;
      shown = null;
      autoSelection.current = null;
      pendingTap.current = false;
      suppressDoubleClick.current = false;
      setPending(null);
      tapRequest.current++;
      if (dialog.current?.open) return; // Keep the draft's source range.
      emojiOpenRef.current = false;
      setEmojiOpen(false);
      setShowEmojiPicker(false);
      hitTesting(false); // Disable synchronously, before React removes the button.
      setSelection(null);
    }
    function position(follow = false, settled = false) {
      if ((!follow && held) || keyHeld || dialog.current?.open) return;
      const nativeSource = root.current ? sourceSelection(root.current) : null;
      const chosen = autoSelection.current;
      const source = nativeSource && chosen ? chosen.candidates[chosen.index] : nativeSource;
      const range = window.getSelection()?.rangeCount
        ? window.getSelection()!.getRangeAt(0)
        : null;
      const bubble = range
        ? selectionBubble(
            Array.from(range.getClientRects()),
            window.innerWidth,
            window.innerHeight,
            window.matchMedia("(pointer: coarse)").matches,
            window.visualViewport ? {
              left: window.visualViewport.offsetLeft,
              top: window.visualViewport.offsetTop,
              right: window.visualViewport.offsetLeft + window.visualViewport.width,
              bottom: window.visualViewport.offsetTop + window.visualViewport.height,
            } : undefined,
            parseFloat(root.current ? getComputedStyle(root.current).getPropertyValue("--selection-safe-right") : "0") || 0,
          )
        : null;
      if (source && bubble && touch && settled && !held && !restoredHoldSelection.current && range && root.current) {
        // Only after settling: a selection ending behind the bottom bar scrolls up so its end
        // shows above the bar. Mobile bottom padding makes this possible even at the document
        // end. Never fight an active native handle drag.
        const bottom = Math.max(...Array.from(range.getClientRects(), r => r.bottom));
        const viewBottom = (window.visualViewport?.offsetTop ?? 0) + (window.visualViewport?.height ?? window.innerHeight);
        const underBar = bottom > viewBottom - SELECTION_BAR_CLEARANCE;
        const delta = underBar ? selectionRevealScroll(bottom, viewBottom) : 0;
        if (delta > 0 && window.innerHeight >= 160) {
          revealUntil = performance.now() + 250;
          hitTesting(false);
          setSelection(null);
          window.scrollBy({ top: delta, behavior: "instant" });
          clearTimeout(timer);
          timer = setTimeout(() => position(true), 100);
          return;
        }
      }
      // Phones: the actions live in a bar along the bottom, so any selection gets them.
      // Desktop: they sit in the right margin beside the selection's last line.
      const coarse = window.matchMedia("(pointer: coarse)").matches;
      const spot = coarse
        ? bubble ? { x: 0, y: 0 } : null
        : range && root.current
          ? marginSpot(Array.from(range.getClientRects()), root.current.getBoundingClientRect().right, window.innerWidth, window.innerHeight)
          : null;
      shown = source && spot ? source : null;
      setSelection(
        source && spot
          ? { ...source, x: spot.x, y: spot.y, text: window.getSelection()?.toString() ?? "" }
          : null,
      );
    }
    function settle() {
      clearTimeout(timer);
      if ((!held && !keyHeld) || (touch && shown))
        timer = setTimeout(() => {
          position(touch && !!shown, true);
          hitTesting(true); // Never leave a settled native adjustment untappable.
        }, touch ? 350 : 140);
    }
    function changed() {
      if (dialog.current?.open || emojiOpenRef.current) return;
      if (pendingTap.current) { hitTesting(false); setSelection(null); return; }
      const source = root.current ? sourceSelection(root.current) : null;
      if (!source) {
        restoredHoldSelection.current = null;
        return hide();
      }
      const restored = restoredHoldSelection.current;
      if (restored && (restored.start !== source.start || restored.end !== source.end))
        restoredHoldSelection.current = null;
      if (autoSelection.current) { position(true, true); return; }
      if (touch && shown && source.start < shown.end && source.end > shown.start) {
        // iOS often exposes only selectionchange for native handle drags.
        // Follow overlapping ranges; a disjoint range is a fresh selection.
        hitTesting(false);
        if (!frame) frame = requestAnimationFrame(() => {
          frame = 0;
          position(true);
        });
        settle();
      } else {
        hide();
        settle();
      }
    }
    function beginTouch() {
      restoredHoldSelection.current = null;
      touch = true;
      held = true;
      // Native handles cannot reliably be distinguished from a fresh long press
      // until the range changes. Prefer following an existing selection.
      if (shown) {
        hitTesting(false);
        settle();
      } else hide();
    }
    function onBubble(event: Event) {
      return event.target instanceof Element &&
        !!event.target.closest(".selection-group, .selection-bar, .comment-selection, .emoji-selection, .emoji-reactor-bar, .emoji-picker-panel, .comment-auto-chip");
    }
    function pointerStart(event: PointerEvent) {
      if (event.button !== 0 || onBubble(event)) return;
      restoredHoldSelection.current = null;
      if (emojiOpenRef.current) {
        window.getSelection()?.removeAllRanges();
        hide();
        return;
      }
      if (event.pointerType === "touch") return beginTouch();
      touch = false;
      held = true;
      hide();
    }
    function pointerEnd(event: PointerEvent) {
      if (event.button !== 0 || !held || touch) return;
      held = false;
      if (!suppressDoubleClick.current) position();
    }
    function mouseEnd() {
      if (touch || !held) return;
      held = false;
      if (!suppressDoubleClick.current) position();
    }
    function touchStart(event: TouchEvent) {
      clearHold();
      if (onBubble(event)) return;
      beginTouch();
      if (event.touches?.length !== 1 || dialog.current?.open || window.getSelection()?.isCollapsed === false) return;
      const touch = event.touches[0];
      if ((touch as Touch & { touchType?: string }).touchType === "stylus") return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest(`${INTERACTIVE}, ${TAP_IGNORE}`)) return;
      const block = target.closest<HTMLElement>(COMMENT_BLOCK);
      if (!block || !root.current?.contains(block)) return;
      const note = holdDocument();
      if (!note) return;
      const anchor = commentAnchorAtPoint(block, target, touch.clientX, touch.clientY, note.content);
      if (!anchor) return;
      hold = { block, target, anchor, touch, startedAt: performance.now(), note };
      block.classList.add("comment-hold");
    }
    function touchMove(event: TouchEvent) {
      if (!hold) return;
      const finger = event.touches[0];
      if (event.touches.length !== 1 || finger.identifier !== hold.touch.identifier || moved(hold.touch, finger)) {
        lastTouchTap.current = null;
        clearHold();
      }
    }
    function touchEnd(event: TouchEvent) {
      const press = hold;
      clearHold();
      if (onBubble(event) || !held || event.touches.length) return;
      held = false;
      if (press && event.cancelable && performance.now() - press.startedAt >= COMMENT_HOLD_MS) {
        const finger = Array.from(event.changedTouches).find(touch => touch.identifier === press.touch.identifier);
        const note = holdDocument();
        if (finger && !moved(press.touch, finger) && note && note.rev === press.note.rev &&
          note.content === press.note.content && root.current?.contains(press.target) && !dialog.current?.open) {
          // Only claim a completed hold. Release retains the user activation needed for iOS focus.
          event.preventDefault();
          lastTouchTap.current = null;
          hide();
          openHeldComment(press.anchor, press.touch.clientX, press.touch.clientY);
          return;
        }
      }
      settle();
    }
    function keyboard(event: KeyboardEvent) {
      if (event.type === "keydown") {
        clearHold();
        restoredHoldSelection.current = null;
      }
      if (event.key === "Escape" && emojiOpenRef.current) {
        emojiOpenRef.current = false;
        setEmojiOpen(false);
        setShowEmojiPicker(false);
        return;
      }
      if (emojiOpenRef.current && event.target instanceof Element && event.target.closest(".emoji-picker-panel")) return;
      // C comments on the selection and E reacts to it, by pressing the visible button. Plain keys
      // only (Cmd/Ctrl+C still copies), never while typing, composing, or with a sheet open.
      if (event.type === "keydown" && shown && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
        !event.isComposing && !dialog.current?.open && !emojiOpenRef.current &&
        !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"))) {
        const button = document.querySelector<HTMLButtonElement>({ c: ".comment-selection", e: ".emoji-selection" }[event.key.toLowerCase()] ?? ":not(*)");
        if (button) {
          event.preventDefault();
          if (!event.repeat) button.click();
          return;
        }
      }
      if (!/^(Arrow|Home$|End$|Page)/.test(event.key)) return;
      touch = false;
      keyHeld = event.type === "keydown";
      hide();
      if (!keyHeld) settle();
    }
    function cancel() {
      clearHold();
      restoredHoldSelection.current = null;
      held = keyHeld = false;
      hide();
    }
    function pointerCancel(event: PointerEvent) {
      clearHold();
      // iOS can hand a long press to native selection before the finger lifts.
      if (event.pointerType === "touch") {
        if (shown) settle();
        else hide();
      } else cancel();
    }
    function touchCancel() {
      clearHold();
      held = false;
      if (shown) settle();
      else hide();
    }
    function viewport(event?: Event) {
      clearHold();
      const view = window.visualViewport;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      setVisualBottom(bottom);
      dialog.current?.style.setProperty(
        "--comment-bottom",
        `${view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0}px`,
      );
      dialog.current?.style.setProperty(
        "--comment-viewport",
        `${view?.height ?? window.innerHeight}px`,
      );
      if (!emojiOpenRef.current && performance.now() >= revealUntil) {
        hide();
        // Keyboard dismissal can resize and pan the viewport without a selectionchange.
        // Keep this refresh independent of the selection timer cancelled by scrolling.
        if (restoredHoldSelection.current &&
          (event?.type === "resize" || (event?.type === "scroll" && restoredViewportTimer))) {
          clearTimeout(restoredViewportTimer);
          restoredViewportTimer = setTimeout(() => {
            restoredViewportTimer = undefined;
            if (!restoredHoldSelection.current || emojiOpenRef.current) return;
            position();
            hitTesting(true);
          }, 350);
        }
      }
    }
    function settlePageWheel() {
      if (!wheelScroll || window.scrollY === wheelScroll.y) return;
      if (performance.now() - wheelScroll.at < 150 &&
        Math.sign(window.scrollY - wheelScroll.y) === wheelScroll.direction)
        restoredHoldSelection.current = null;
      wheelScroll = null;
    }
    function scroll(event: Event) {
      clearHold();
      if (event.target instanceof Element && root.current?.contains(event.target) &&
        event.target.matches(".prose-table, .code-block pre")) {
        // Keyboard panning moves the viewport, not the note's internal scrollers.
        restoredHoldSelection.current = null;
      }
      settlePageWheel();
      if (performance.now() < revealUntil) return;
      // Focusing and scrolling inside the picker can move the visual viewport.
      // Outside taps still dismiss the bar through pointerStart.
      if (!emojiOpenRef.current) hide();
    }
    function wheel(event: WheelEvent) {
      // A preceding wheel may have moved the page before its scroll event arrives.
      settlePageWheel();
      wheelScroll = null;
      const page = document.scrollingElement;
      if (!restoredHoldSelection.current || !page || !event.deltaY || event.ctrlKey) return;
      const y = window.scrollY;
      const canScroll = event.deltaY < 0 ? y > 0 : Math.ceil(y) < page.scrollHeight - page.clientHeight;
      if (canScroll) wheelScroll = { y, direction: Math.sign(event.deltaY), at: performance.now() };
    }
    viewport();
    document.addEventListener("selectionchange", changed);
    document.addEventListener("pointerdown", pointerStart, true);
    document.addEventListener("pointerup", pointerEnd, true);
    document.addEventListener("mouseup", mouseEnd, true);
    document.addEventListener("touchstart", touchStart, { capture: true, passive: true });
    document.addEventListener("touchmove", touchMove, { capture: true, passive: true });
    document.addEventListener("touchend", touchEnd, { capture: true, passive: false });
    document.addEventListener("selectstart", suppressNativeHold, true);
    document.addEventListener("contextmenu", suppressNativeHold, true);
    document.addEventListener("pointercancel", pointerCancel, true);
    document.addEventListener("touchcancel", touchCancel, true);
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("keyup", keyboard, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("scroll", viewport);
    return () => {
      clearHold();
      rankAbort.current?.abort();
      clearTimeout(timer);
      clearTimeout(restoredViewportTimer);
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("pointerdown", pointerStart, true);
      document.removeEventListener("pointerup", pointerEnd, true);
      document.removeEventListener("mouseup", mouseEnd, true);
      document.removeEventListener("touchstart", touchStart, true);
      document.removeEventListener("touchmove", touchMove, true);
      document.removeEventListener("touchend", touchEnd, true);
      document.removeEventListener("selectstart", suppressNativeHold, true);
      document.removeEventListener("contextmenu", suppressNativeHold, true);
      document.removeEventListener("pointercancel", pointerCancel, true);
      document.removeEventListener("touchcancel", touchCancel, true);
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("keyup", keyboard, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("wheel", wheel, true);
      window.visualViewport?.removeEventListener("resize", viewport);
      window.visualViewport?.removeEventListener("scroll", viewport);
    };
  }, []);

  function chooseAuto(index: number) {
    const state = autoSelection.current;
    if (!state || !root.current) return;
    state.index = index;
    const candidate = state.candidates[index];
    if (selectSourceRange(root.current, candidate.start, candidate.end))
      document.dispatchEvent(new Event("selectionchange"));
  }

  async function tapWord(x: number, y: number) {
    if (!root.current || dialog.current?.open) return;
    const offset = tapSourceOffset(root.current, x, y, content);
    if (offset === null) return;
    const candidates = tapCandidates(content, offset);
    if (!candidates.length) return;
    const requestId = ++tapRequest.current;
    const baseline = heuristicRanking(candidates);
    const started = performance.now();
    const waitMs = 700;
    rankAbort.current?.abort();
    pendingTap.current = true;
    autoSelection.current = null;
    setPending({ x: Math.min(x + 9, window.innerWidth - 24), y: Math.max(4, y - 12) });
    setSelection(null);
    window.getSelection()?.removeAllRanges();

    // Show one selection after at least 200 ms, at most 700 ms.
    // A late reply never replaces the displayed quote.
    const answer: { current: RankAnswer | null; done: boolean; completedAt: number } = { current: null, done: false, completedAt: 0 };
    const controller = new AbortController();
    rankAbort.current = controller;
    const responseDone = fetch("/api/tap-select", {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ context: tapContext(content, offset), candidates }),
      signal: controller.signal,
    }).then(async response => response.ok ? response.json() : null)
      .then(data => { answer.current = data; })
      .catch(() => {})
      .finally(() => {
        answer.done = true;
        answer.completedAt = performance.now();
        if (rankAbort.current === controller) rankAbort.current = null;
      });
    await new Promise(resolve => setTimeout(resolve, 200));
    if (!answer.done && waitMs > 200) {
      let deadlineTimer: ReturnType<typeof setTimeout>;
      await Promise.race([responseDone, new Promise(resolve => {
        deadlineTimer = setTimeout(resolve, Math.max(0, waitMs - (performance.now() - started)));
      })]);
      clearTimeout(deadlineTimer!);
    }
    if (requestId !== tapRequest.current || !pendingTap.current) {
      controller.abort();
      return;
    }
    const onTime = answer.done && answer.completedAt - started <= waitMs;
    const usable = onTime ? answer.current : null;
    const ranking = usable?.ranking;
    const valid = Array.isArray(ranking) && ranking.length === candidates.length &&
      new Set(ranking).size === candidates.length &&
      ranking.every(i => Number.isInteger(i) && i >= 0 && i < candidates.length);
    const finalRanking = valid ? ranking : baseline;
    const picked = candidates[finalRanking[0]];
    if (usable?.suggested && usable.emojis?.length === 3) {
      emojiSuggestionKey.current = `${rev}:${picked.start}:${picked.end}`;
      setSuggestedEmojis(usable.emojis);
    } else emojiSuggestionKey.current = "";
    pendingTap.current = false;
    setPending(null);
    autoSelection.current = {
      candidates, ranking: finalRanking, index: finalRanking[0],
      requestId,
    };
    chooseAuto(finalRanking[0]);
    if (!valid) controller.abort();
  }

  function stepAuto(direction: -1 | 1) {
    const state = autoSelection.current;
    if (!state) return;
    const next = adjacentSizeCandidate(state.candidates, state.ranking, state.index, direction);
    if (next !== undefined) chooseAuto(next);
  }

  function open(id: string, rect: { left: number; bottom: number }, anchor?: CommentAnchor) {
    emojiOpenRef.current = false;
    setEmojiOpen(false);
    rankAbort.current?.abort();
    tapRequest.current++; // A late rank must not change an open composer.
    autoSelection.current = null;
    pendingTap.current = false;
    setPending(null);
    heldComment.current = anchor ? { anchor, content } : null;
    // Mount and focus inside the tap's user activation, not an effect/timeout:
    // iOS can then show the keyboard without another tap on the field.
    flushSync(() => {
      if (anchor) setSelection({ ...anchor, x: rect.left, y: rect.bottom });
      setActive(id);
      setDraft("");
      setError("");
      setShowEmojiPicker(false);
    });
    const sheet = dialog.current!;
    if (!sheet.open) sheet.showModal();
    sheet.style.setProperty("--comment-x", `${rect.left}px`);
    sheet.style.setProperty(
      "--comment-y",
      `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - sheet.offsetHeight - 12))}px`,
    );
    window.getSelection()?.removeAllRanges();
    if (id !== "list") input.current?.focus({ preventScroll: true });
  }
  async function submit(operation: CommentOperation) {
    if (busy) return;
    readVersion.current++;
    setBusy(true);
    setError("");
    try {
      const response = await noteFetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          if_rev: snapshot?.rev ?? rev,
          operations: [operation],
        }),
      });
      const data = await readJsonSafe(response);
      if (isNoteSwitchedResponse(response.status, data)) return;
      if (!response.ok) throw new Error(apiErrorMessage(data, "Couldn't save comment."));
      const next = data as Snapshot;
      setSnapshot(next);
      await onChange(next.content, next.rev, next.responses, next.front_matter);
      setDraft("");
      setSelection(null);
      emojiOpenRef.current = false;
      setEmojiOpen(false);
      setShowEmojiPicker(false);
      if (operation.action === "create") {
        heldComment.current = null;
        dialog.current?.close();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function send() {
    if (!draft.trim() || busy) return;
    if (thread) void submit({ action: "reply", id: thread.id, text: draft });
    else if (selection)
      void submit({
        action: "create",
        start: selection.start,
        end: selection.end,
        text: draft,
      });
  }
  function sendEmoji(emoji: string) {
    if (!selection || busy) return;
    void submit({ action: "create", start: selection.start, end: selection.end, text: emoji });
  }
  const writeResponses = useCallback(async (changes: ResponseChange[]) => {
    if (reactionBusy || !snapshot || snapshot.rev !== rev) return;
    setReactionBusy(true);
    setReactionError("");
    try {
      const response = await noteFetch("/api/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ if_rev: snapshot.rev, changes }),
      });
      const data = await readJsonSafe(response);
      if (isNoteSwitchedResponse(response.status, data)) return;
      if (!response.ok) {
        if (response.status === 409 && typeof data.rev === "number") onRevision(data.rev);
        throw new Error(apiErrorMessage(data, "Couldn't save reaction."));
      }
      const nextRev = data.rev as number;
      const nextResponses = data.responses as ResponseEntry[];
      setSnapshot({ ...snapshot, rev: nextRev, responses: nextResponses });
      await onChange(content, nextRev, nextResponses);
      for (const change of changes) setReactionDrafts(previous => {
        const next = { ...previous };
        if (next[change.block_id] === change) delete next[change.block_id];
        return next;
      });
    } catch (error) {
      setReactionError((error as Error).message);
    } finally {
      setReactionBusy(false);
    }
  }, [reactionBusy, snapshot, rev, onRevision, onChange, content, noteFetch]);
  function changeReaction(change: ResponseChange, persist: boolean) {
    setReactionDrafts(previous => ({ ...previous, [change.block_id]: change }));
    reactionSaveDelay.current = persist ? 0 : 350;
    setReactionError("");
  }
  useEffect(() => {
    if (reactionBusy || reactionError || !snapshot || snapshot.rev !== rev) return;
    const pending = blocks.find(block => reactionDrafts[block.id]);
    if (!pending) return;
    const timer = setTimeout(() => void writeResponses([reactionDrafts[pending.id]]), reactionSaveDelay.current);
    return () => clearTimeout(timer);
  }, [blocks, reactionBusy, reactionError, reactionDrafts, snapshot, rev, writeResponses]);
  return (
    <>
      {toolbar(<>
        <ToolbarButton
          label={`Comments (${openCount} open)`}
          onClick={(e) => {
            open("list", e.currentTarget.getBoundingClientRect());
            void load();
          }}
        >
          <MessageCircle size={18} />
          {openCount > 0 && (
            <span className="comment-count" aria-hidden="true">
              {openCount}
            </span>
          )}
        </ToolbarButton>
      </>, (
        // The note toolbar is capped at five actions; drawing lives in More (the ink toolbar has Done).
        <button type="button" className="toolbar-menu-item" aria-pressed={drawing} onClick={event => {
          closeMenu(event.currentTarget);
          setDrawing(value => !value);
          setSelection(null);
          window.getSelection()?.removeAllRanges();
        }}><Highlighter size={18} aria-hidden="true" />{drawing ? "Stop drawing" : "Draw on note"}</button>
      ))}
      {error && !active && (
        <p role="alert" className="mb-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div
        ref={element => { root.current = element; setRootElement(element); }}
        className="tap-select"
        onMouseDownCapture={(e) => {
          if ((e.target as HTMLElement).closest(TAP_IGNORE)) return;
          if (!window.matchMedia("(pointer: coarse)").matches && e.detail >= 2) {
            suppressDoubleClick.current = true;
            e.preventDefault(); // The browser must not flash its native word selection.
          }
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest(TAP_IGNORE)) return;
          if (!window.matchMedia("(pointer: coarse)").matches) {
            e.preventDefault();
            suppressDoubleClick.current = false;
            void tapWord(e.clientX, e.clientY);
          }
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(`${INTERACTIVE}, ${TAP_IGNORE}`)) { lastTouchTap.current = null; return; }
          if (window.getSelection()?.toString()) { lastTouchTap.current = null; return; }
          const mark = (e.target as HTMLElement).closest<HTMLElement>(
            "[data-comments]",
          );
          if (mark) {
            lastTouchTap.current = null;
            open(mark.dataset.comments!.split(" ")[0], mark.getBoundingClientRect());
            return;
          }
          if (!window.matchMedia("(pointer: coarse)").matches) return;
          const now = performance.now();
          const previous = lastTouchTap.current;
          const nearby = previous && now - previous.at <= 350 && now - previous.at >= 0 &&
            Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 25 &&
            Math.abs(window.scrollX - previous.scrollX) <= 2 && Math.abs(window.scrollY - previous.scrollY) <= 2;
          lastTouchTap.current = nearby ? null : { at: now, x: e.clientX, y: e.clientY, scrollX: window.scrollX, scrollY: window.scrollY };
          if (nearby) { e.preventDefault(); void tapWord(e.clientX, e.clientY); }
        }}
      >
        <ContentViewer content={content} markdown={markdown} reactionBlocks={blocks} comments={threads} responses={visibleResponses} drafts={reactionDrafts} onReaction={changeReaction} onTextFocus={setReactionTextFocused} busy={!snapshot || snapshot.rev !== rev} />
        {rootElement && (drawing || !!ink?.strokes.length) && (
          <InkLayer root={rootElement} content={content} drawing={drawing} snapshot={ink ?? { ink_rev: 0, strokes: [] }} onSnapshot={setInk} onDone={() => setDrawing(false)} />
        )}
      </div>
      {/* Saving is silent on screen (screen readers still hear it); only a failure shows. */}
      {blocks.length > 0 && (reactionError
        ? <div className="reaction-status">
            <span role="status">Choices not saved</span>
            <p role="alert">{reactionError} <button type="button" onClick={() => void load()}>Refresh choices</button></p>
          </div>
        : <span role="status" className="sr-only">{reactionBusy || Object.keys(reactionDrafts).length ? "Saving choices…" : "Choices saved"}</span>)}
      {pending && !active && <span className="tap-pending" role="status" aria-label="Choosing quote" style={{ left: pending.x, top: pending.y }} />}
      {selection && !active && (() => {
        // Figma SelectionGroup / ReactBar (desktop) and SelectionBar (phones): slab is what is
        // chosen and the one thing to do with it, so the selection's actions are slab too.
        const coarse = window.matchMedia("(pointer: coarse)").matches;
        const state = autoSelection.current;
        const size = state ? state.candidates[state.index].end - state.candidates[state.index].start : 0;
        const smaller = !!state && state.ranking.some(i => state.candidates[i].end - state.candidates[i].start < size);
        const larger = !!state && state.ranking.some(i => state.candidates[i].end - state.candidates[i].start > size);
        const viewBottom = visualBottom || window.innerHeight;
        const sizing = state && <>
          <SelectionActionButton label="Smaller selection" className={`${toolbarButtonClass} comment-auto-chip`} disabled={!smaller} onPointerDown={e => e.preventDefault()} onClick={() => stepAuto(-1)}><Minus size={20} /></SelectionActionButton>
          <SelectionActionButton label="Larger selection" className={`${toolbarButtonClass} comment-auto-chip`} disabled={!larger} onPointerDown={e => e.preventDefault()} onClick={() => stepAuto(1)}><Plus size={20} /></SelectionActionButton>
        </>;
        const openReact = () => { emojiOpenRef.current = true; setEmojiOpen(true); setShowEmojiPicker(false); setError(""); };
        // Phones use the touch-safe button so a tap never collapses the selection first.
        const comment = coarse
          ? <SelectionActionButton label="Comment on selection" className={`${toolbarButtonClass} comment-selection`} onPointerDown={e => e.preventDefault()} onClick={e => open("new", e.currentTarget.getBoundingClientRect())}><MessageSquarePlus size={20} /></SelectionActionButton>
          : <button type="button" className="comment-selection selection-action" aria-label="Comment on selection" aria-keyshortcuts="C"
              onPointerDown={e => e.preventDefault()} onClick={e => open("new", e.currentTarget.getBoundingClientRect())}>
              <MessageSquarePlus size={20} /><span className="shortcut-tooltip" aria-hidden="true">Comment<kbd>C</kbd></span>
            </button>;
        const react = coarse
          ? <SelectionActionButton label="React to selection" className={`${toolbarButtonClass} emoji-selection`} aria-expanded={emojiOpen} onPointerDown={e => e.preventDefault()} onClick={openReact}><SmilePlus size={20} /></SelectionActionButton>
          : <button type="button" className="emoji-selection selection-action" aria-label="React to selection" aria-keyshortcuts="E" aria-expanded={emojiOpen}
              onPointerDown={e => { emojiOpenRef.current = true; e.preventDefault(); }} onClick={openReact}>
              <SmilePlus size={20} /><span className="shortcut-tooltip" aria-hidden="true">React<kbd>E</kbd></span>
            </button>;
        const emojis = <>
          {suggestedEmojis.map((emoji, index) => <button type="button" key={`${index}-${emoji}`} className="selection-action" disabled={busy} aria-label={`React with ${emoji}`} onClick={() => sendEmoji(emoji)}>{emoji}</button>)}
          <button type="button" className="selection-action" aria-label="Search emoji" aria-expanded={showEmojiPicker} onClick={() => setShowEmojiPicker(value => !value)}><Search size={20} /></button>
        </>;
        const pickerWidth = Math.min(320, window.innerWidth - 16);
        if (coarse) {
          const bottom = Math.max(0, window.innerHeight - viewBottom);
          const pickerHeight = Math.min(310, Math.max(180, viewBottom - 160));
          return <>
            {emojiOpen
              ? <div className="selection-bar emoji-reactor-bar" role="toolbar" aria-label="Emoji reactions" style={{ bottom }}>
                  {emojis}
                  <span className="selection-bar-spacer" />
                  <SelectionActionButton label="Back" onClick={() => { emojiOpenRef.current = false; setEmojiOpen(false); setShowEmojiPicker(false); }}><X size={20} /></SelectionActionButton>
                </div>
              : <div className="selection-bar" role="toolbar" aria-label="Selection" style={{ bottom }}>
                  {sizing}
                  <span className="selection-bar-spacer" />
                  {react}{comment}
                </div>}
            {emojiOpen && showEmojiPicker && <div className="emoji-picker-panel" style={{ left: 8, bottom: bottom + 72, width: pickerWidth }}>
              <NoteEmojiPicker height={pickerHeight} onSelect={sendEmoji} />
            </div>}
            {emojiOpen && error && <p className="emoji-reactor-error" role="alert" style={{ left: 16, right: 16, bottom: bottom + 72 }}>{error}</p>}
          </>;
        }
        const pickerHeight = Math.min(310, Math.max(180, viewBottom - 16));
        const below = selection.y + GROUP_HEIGHT + 8;
        const pickerTop = below + pickerHeight < viewBottom ? below : Math.max(8, selection.y - pickerHeight - 8);
        const left = Math.min(selection.x, window.innerWidth - pickerWidth - 8);
        return <>
          {emojiOpen
            ? <div className="selection-group emoji-reactor-bar" role="toolbar" aria-label="Emoji reactions" style={{ left: selection.x, top: selection.y }}>{emojis}</div>
            : <div className="selection-group" role="toolbar" aria-label="Selection" style={{ left: selection.x, top: selection.y }}>
                {sizing}{state && <span className="selection-divider" aria-hidden="true" />}
                {comment}{react}
              </div>}
          {emojiOpen && showEmojiPicker && <div className="emoji-picker-panel" style={{ left, top: pickerTop, width: pickerWidth }}>
            <NoteEmojiPicker height={pickerHeight} onSelect={sendEmoji} />
          </div>}
          {emojiOpen && error && <p className="emoji-reactor-error" role="alert" style={{ left: selection.x, top: below, maxWidth: 272 }}>{error}</p>}
        </>;
      })()}
      <dialog
        ref={dialog}
        className="comment-sheet"
        aria-label={active === "list" ? "Comments" : "Comment thread"}
        onClose={() => {
          const held = heldComment.current;
          heldComment.current = null;
          setActive(null);
          setSelection(null);
          setShowEmojiPicker(false);
          // Dismissing an unsent hold comment leaves a selection to extend or copy.
          if (held && held.content === content && root.current &&
            selectSourceRange(root.current, held.anchor.start, held.anchor.end))
            restoredHoldSelection.current = held.anchor;
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            const rect = e.currentTarget.getBoundingClientRect();
            if (
              e.clientX < rect.left ||
              e.clientX > rect.right ||
              e.clientY < rect.top ||
              e.clientY > rect.bottom
            )
              e.currentTarget.close();
          }
        }}
      >
        <div className="comment-heading">
          {active === "list" ? (
            <label className={`comment-filter tag relative cursor-pointer${showResolved ? " tag-on" : ""}`}>
              <input
                type="checkbox"
                className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-full opacity-0"
                aria-label="Show resolved"
                checked={showResolved}
                onChange={(e) => setShowResolved(e.target.checked)}
              />
              <span className="tag-label">resolved</span>{" "}
              <span className="tag-count">{threads.filter((t) => t.resolved).length}</span>
            </label>
          ) : (
            <blockquote className="comment-quote">
              {thread
                ? plainQuote(thread.anchor.exact)
                : (selection?.text ?? "")}
            </blockquote>
          )}
          {thread && (
            <ToolbarButton
              className="comment-icon group"
              label={thread.resolved ? "Reopen thread" : "Resolve thread"}
              disabled={busy}
              onClick={() =>
                void submit({
                  action: thread.resolved ? "reopen" : "resolve",
                  id: thread.id,
                })
              }
            >
              {thread.resolved ? <RotateCcw size={20} /> : <Check size={20} />}
            </ToolbarButton>
          )}
          <ToolbarButton
            className="comment-icon group"
            label="Close"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} />
          </ToolbarButton>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}{" "}
            <button
              className="underline"
              disabled={busy}
              onClick={() => {
                setSelection(null);
                void load();
              }}
            >
              Refresh comments
            </button>
          </p>
        )}
        {active === "list" ? (
          <div className="comment-list">
            {threads
              .filter((t) => showResolved || !t.resolved)
              .map((t) => (
                <button
                  className="comment-row"
                  key={t.id}
                  data-resolved={t.resolved ? "" : undefined}
                  data-outdated={t.location.state === "outdated" ? "" : undefined}
                  onClick={(e) =>
                    open(t.id, e.currentTarget.getBoundingClientRect())
                  }
                >
                  {/* Status is shown (check, muted, struck-through quote) and said only to screen readers. */}
                  <span className="sr-only">
                    {t.resolved ? "Resolved" : "Open"}
                    {t.location.state === "outdated" ? " · Outdated" : ""}
                    {" · "}
                  </span>
                  <span className="comment-anchor">
                    {t.resolved && <Check aria-hidden="true" />}
                    <span>{plainQuote(t.anchor.exact)}</span>
                  </span>
                  <span className="comment-body">{t.messages[0].text}</span>
                </button>
              ))}
            {!threads.filter((t) => showResolved || !t.resolved).length && (
              <p className="comment-empty">
                {threads.length
                  ? "No open comments."
                  : "No comments yet. Select text to start one."}
              </p>
            )}
          </div>
        ) : (
          <>
            {thread?.location.state === "outdated" && (
              <p className="comment-author">
                Outdated · Original quote
              </p>
            )}
            <div className="comment-messages comment-thread-body">
              {thread?.messages.map((message, index) => (
                <div key={index}>
                  <p className="comment-author">{message.author}</p>
                  <p className="comment-text">{message.text}</p>
                </div>
              ))}
            </div>
            <form
              className="comment-compose"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <textarea
                ref={input}
                aria-label={thread ? "Reply as You" : "Comment as You"}
                placeholder={thread ? "Reply…" : "Comment…"}
                rows={1}
                maxLength={4000}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    (e.metaKey ||
                      e.ctrlKey ||
                      window.matchMedia("(pointer: fine)").matches)
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <ToolbarButton
                className="comment-icon group"
                type="submit"
                label={thread ? "Send reply" : "Send comment"}
                disabled={busy || !draft.trim() || (!thread && !selection)}
              >
                <Send size={16} />
              </ToolbarButton>
            </form>
          </>
        )}
      </dialog>
    </>
  );
}
