"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Check, MessageCircle, MessageSquarePlus, Minus, Plus, RotateCcw, Search, Send, SmilePlus, X } from "lucide-react";
import dynamic from "next/dynamic";

import { CommentRail } from "./CommentRail";
import { ScrollActions } from "./ScrollActions";
import { ContentViewer, type ResponseChange } from "./ContentViewer";
import { ToolbarButton, toolbarButtonClass } from "./ToolbarButton";
import { SelectionActionButton } from "./SelectionActionButton";
import { GROUP_HEIGHT, SELECTION_BAR_CLEARANCE, commentTop, marginSpot, plainQuote, selectionBubble, selectionRevealScroll } from "../lib/comment-presentation";
import { selectSourceRange, sourceSelection, tapSourceOffset } from "../lib/comment-markup";
import { adjacentSizeCandidate, heuristicRanking, tapCandidates, tapContext, type TapCandidate } from "../lib/tap-select";
import type { CommentOperation, LocatedThread } from "../lib/comments";
import type { DisplayFrontMatter } from "../lib/frontmatterBody";
import { reactionBlocksFromMarkdown, type ResponseEntry } from "../lib/reactionBlocks";
import { DEFAULT_EMOJI } from "../lib/emoji-suggestions";
import { apiErrorMessage, isNoteSwitchedResponse, readJsonSafe } from "../lib/noteClient";
import { useNoteSession } from "./NoteSession";
import { useVoiceHold } from "./useVoiceHold";
import { ImageReviewContext, type ReviewPinDraft, type ReviewSaveResult, type ReviewStamp } from "./ImageReviewCanvas";
import type { ImageStroke } from "../lib/image-review";

const NoteEmojiPicker = dynamic(() => import("./NoteEmojiPicker"), {
  ssr: false,
  loading: () => <p role="status" className="text-muted">Loading emoji…</p>,
});

type Snapshot = {
  rev: number;
  content: string;
  comments: LocatedThread[];
  image_review: ImageStroke[];
  review_note: string;
  responses: ResponseEntry[];
  front_matter?: DisplayFrontMatter | null;
};
type RankAnswer = { ranking: number[]; emojis?: string[]; suggested?: boolean };
type AutoSelection = { candidates: TapCandidate[]; ranking: number[]; index: number; requestId: number };
type Selection = {
  start: number;
  end: number;
  x: number;
  y: number;
  size: number;
  above?: boolean;
  text: string;
};
/** Where a voice comment goes, fixed when V goes down. */
type VoiceTarget = Selection & { content: string };
/** Regions that own their taps; React events from the portaled lightbox still bubble here. */
const TAP_IGNORE = ".note-image, .note-image-placeholder, .note-lightbox, .note-embed, .note-embed-dialog";

function positionCommentSheet(sheet: HTMLDialogElement, preferredTop: number) {
  const view = window.visualViewport;
  const height = view?.height ?? window.innerHeight;
  // The keyboard can shorten innerHeight while the fixed dialog's containing block stays tall.
  // Position from the visible rectangle itself, including any pan to the focused field.
  sheet.style.setProperty("--comment-view-bottom", `${(view?.offsetTop ?? 0) + height}px`);
  sheet.style.setProperty("--comment-view-left", `${view?.offsetLeft ?? 0}px`);
  sheet.style.setProperty("--comment-view-width", `${view?.width ?? window.innerWidth}px`);
  sheet.style.setProperty("--comment-viewport", `${height}px`);
  sheet.style.setProperty("--comment-y", `${commentTop(preferredTop, sheet.offsetHeight)}px`);
}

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
  toolbar: (commentsButton: ReactNode) => ReactNode;
}) {
  const { noteFetch } = useNoteSession();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [settledRev, setSettledRev] = useState<number>();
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
  const [pinDraft, setPinDraft] = useState<ReviewPinDraft | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [showResolved, setShowResolved] = useState(false);
  const [reactionDrafts, setReactionDrafts] = useState<Record<string, ResponseChange>>({});
  const [reactionBusy, setReactionBusy] = useState(false);
  const [reactionError, setReactionError] = useState("");
  const [reactionTextFocused, setReactionTextFocused] = useState(false);
  const reactionSaveDelay = useRef(0);
  const readVersion = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const popoverTop = useRef(0);
  const actions = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const voiceKey = useRef("");
  const { phase: voicePhase, transcribing, notice: voiceNotice, press: pressVoice, release: releaseVoice, cancel: cancelVoice,
    interrupt: interruptVoice, active: voiceActive, holding: holdingVoice } = useVoiceHold<VoiceTarget>({ noteFetch, place: placeVoice });
  const currentSnapshot = snapshot?.rev === rev && snapshot.content === content ? snapshot : null;
  // A new draft is fine during refresh. Its write must not invalidate the
  // in-flight read that replaces the old snapshot and releases the rail.
  const commentsPending = !currentSnapshot && settledRev !== rev;
  const busy = saving || commentsPending;
  const threads = currentSnapshot?.comments ?? [];
  const thread = threads.find((t) => t.id === active);
  const reviewStamp = currentSnapshot?.review_note ? { rev, note: currentSnapshot.review_note } : null;
  const openCount = threads.filter((t) => !t.resolved).length;
  // What a voice comment needs once its transcript arrives, several renders after V went down.
  const current = useRef({ content, busy, active, selection, pinDraft, submit, open });
  useEffect(() => { current.current = { content, busy, active, selection, pinDraft, submit, open }; });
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
      } finally {
        if (!signal?.aborted && version === readVersion.current) setSettledRev(rev);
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
    // The state changes in load follow the asynchronous comments request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => controller.abort();
  }, [load, rev]);

  useEffect(() => {
    if (selectionStart === undefined || selectionEnd === undefined) return;
    const key = `${rev}:${selectionStart}:${selectionEnd}`;
    if (emojiSuggestionKey.current === key) return;
    emojiSuggestionKey.current = key;
    setSuggestedEmojis(DEFAULT_EMOJI);
    const controller = new AbortController();
    void fetch("/api/emoji-suggest", {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ selection: content.slice(selectionStart, selectionEnd), context: tapContext(content, selectionStart) }),
      signal: controller.signal,
    }).then(response => response.ok ? response.json() : null).then(data => {
      if (!controller.signal.aborted && emojiSuggestionKey.current === key &&
        Array.isArray(data?.emojis) && data.emojis.length === 3 && data.emojis.every((emoji: unknown) => typeof emoji === "string"))
        setSuggestedEmojis(data.emojis);
    }).catch(() => {});
    return () => controller.abort();
  }, [selectionStart, selectionEnd, content, rev]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let frame = 0;
    let revealUntil = 0;
    let shown: { start: number; end: number } | null = null;
    let held = false;
    let keyHeld = false;
    let touch = window.matchMedia("(pointer: coarse)").matches;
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
      if (source && bubble && touch && settled && !held && range && root.current) {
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
          ? { ...source, x: spot.x, y: spot.y, size: GROUP_HEIGHT, text: window.getSelection()?.toString() ?? "" }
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
      if (!source) return hide();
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
      if (onBubble(event)) return;
      beginTouch();
    }
    function touchEnd(event: TouchEvent) {
      if (onBubble(event) || !held || event.touches.length) return;
      held = false;
      settle();
    }
    function keyboard(event: KeyboardEvent) {
      // A recording can end with V still down. Its repeats must not type into the composer that opens.
      if (voiceKey.current && event.code === voiceKey.current) {
        if (event.type === "keyup" || !event.repeat) voiceKey.current = "";
        else if (!holdingVoice()) { event.preventDefault(); return; }
      }
      // While V is held it owns the keyboard: its keyup finishes even if focus moved, Escape cancels.
      if (holdingVoice()) {
        const v = holdingVoice(event.code);
        if (event.type === "keyup") { if (v) releaseVoice(); return; }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelVoice(); return; }
        // macOS never sends V's keyup while Command is down.
        if (event.key === "Meta") { interruptVoice(); return; }
        if (!v) return;
        // A fresh press means the last keyup went missing, so ask before posting whatever it heard since.
        event.preventDefault();
        if (!event.repeat) { voiceKey.current = event.code; releaseVoice(true); }
        return;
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
        // Hold V to speak a comment.
        if (event.key.toLowerCase() === "v") {
          event.preventDefault();
          if (event.repeat) return;
          voiceKey.current = event.code;
          const { selection: placed, content: source } = current.current;
          void pressVoice({ x: placed?.x ?? 0, y: placed?.y ?? 0, size: GROUP_HEIGHT, ...shown, text: window.getSelection()?.toString() ?? "", content: source }, event.code);
          return;
        }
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
      held = keyHeld = false;
      hide();
    }
    function blur() {
      // The microphone prompt takes focus. Keep the selection so V can be held again.
      if (voiceActive()) interruptVoice();
      else cancel();
    }
    function pointerCancel(event: PointerEvent) {
      // iOS can hand a long press to native selection before the finger lifts.
      if (event.pointerType === "touch") {
        if (shown) settle();
        else hide();
      } else cancel();
    }
    function touchCancel() {
      held = false;
      if (shown) settle();
      else hide();
    }
    function viewport() {
      const view = window.visualViewport;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      setVisualBottom(bottom);
      if (dialog.current?.open) positionCommentSheet(dialog.current, popoverTop.current);
      if (!emojiOpenRef.current && performance.now() >= revealUntil) hide();
    }
    function scroll() {
      if (performance.now() < revealUntil) return;
      // Focusing and scrolling inside the picker can move the visual viewport.
      // Outside taps still dismiss the bar through pointerStart.
      if (!emojiOpenRef.current) hide();
    }
    viewport();
    const resize = new ResizeObserver(() => {
      if (dialog.current?.open) positionCommentSheet(dialog.current, popoverTop.current);
    });
    resize.observe(dialog.current!);
    document.addEventListener("selectionchange", changed);
    document.addEventListener("pointerdown", pointerStart, true);
    document.addEventListener("pointerup", pointerEnd, true);
    document.addEventListener("mouseup", mouseEnd, true);
    document.addEventListener("touchstart", touchStart, { capture: true, passive: true });
    document.addEventListener("touchend", touchEnd, true);
    document.addEventListener("pointercancel", pointerCancel, true);
    document.addEventListener("touchcancel", touchCancel, true);
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("keyup", keyboard, true);
    window.addEventListener("blur", blur);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("scroll", viewport);
    return () => {
      resize.disconnect();
      rankAbort.current?.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("pointerdown", pointerStart, true);
      document.removeEventListener("pointerup", pointerEnd, true);
      document.removeEventListener("mouseup", mouseEnd, true);
      document.removeEventListener("touchstart", touchStart, true);
      document.removeEventListener("touchend", touchEnd, true);
      document.removeEventListener("pointercancel", pointerCancel, true);
      document.removeEventListener("touchcancel", touchCancel, true);
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("keyup", keyboard, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", viewport);
      window.visualViewport?.removeEventListener("resize", viewport);
      window.visualViewport?.removeEventListener("scroll", viewport);
    };
  }, [pressVoice, releaseVoice, cancelVoice, interruptVoice, voiceActive, holdingVoice]);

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

  function open(id: string, rect: { left: number; bottom: number }, pin: ReviewPinDraft | null = null, fromLightbox = false) {
    emojiOpenRef.current = false;
    setEmojiOpen(false);
    rankAbort.current?.abort();
    tapRequest.current++; // A late rank must not change an open composer.
    autoSelection.current = null;
    pendingTap.current = false;
    setPending(null);
    // Mount and focus inside the tap's user activation, not an effect/timeout:
    // iOS can then show the keyboard without another tap on the field.
    flushSync(() => {
      setActive(id);
      setPinDraft(pin);
      if (pin) setSelection(null);
      setDraft("");
      setError("");
      setShowEmojiPicker(false);
    });
    const sheet = dialog.current!;
    sheet.toggleAttribute("data-reader-thread", id !== "list" && !pin && !fromLightbox);
    popoverTop.current = rect.bottom + 8;
    if (!sheet.open) sheet.showModal();
    sheet.style.setProperty("--comment-x", `${rect.left}px`);
    positionCommentSheet(sheet, popoverTop.current);
    window.getSelection()?.removeAllRanges();
    if (id !== "list") input.current?.focus({ preventScroll: true });
  }
  /** `background` saves without touching whatever the reader has open, and leaves errors to the caller. Aborted means the reader left. */
  async function submit(operation: CommentOperation, stamp?: ReviewStamp, background?: AbortSignal): Promise<ReviewSaveResult> {
    const mark = operation.action === "draw" || operation.action === "pin";
    function fail(message: string, conflict = false): ReviewSaveResult {
      if (!background) setError(message);
      return { status: conflict ? "conflict" : "error", message };
    }
    if (writing.current) return fail("Another change is saving. Try again in a moment.");
    if (mark && (!stamp || stamp.rev !== rev || stamp.note !== reviewStamp?.note))
      return fail("Note changed. Reopen the note before adding image marks.", true);
    writing.current = true;
    readVersion.current++;
    setSaving(true);
    if (!background) setError("");
    try {
      const response = await noteFetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          if_rev: stamp?.rev ?? rev,
          review_note: stamp?.note,
          operations: [operation],
        }),
      });
      const data = await readJsonSafe(response);
      if (!response.ok) {
        if (response.status === 409 && typeof data.rev === "number") onRevision(data.rev);
        const fallback = operation.action === "draw" ? "Couldn't save ink." : "Couldn't save comment.";
        const message = apiErrorMessage(data, fallback);
        if (!mark && isNoteSwitchedResponse(response.status, data)) return { status: "conflict", message };
        return fail(message, response.status === 409 || response.status === 404);
      }
      if (background?.aborted) return { status: "saved" }; // An open editor must not be reset.
      const next = data as Snapshot;
      readVersion.current++;
      setSnapshot(next);
      await onChange(next.content, next.rev, next.responses, next.front_matter);
      if (operation.action === "draw" || background) return { status: "saved" };
      setDraft("");
      setSelection(null);
      emojiOpenRef.current = false;
      setEmojiOpen(false);
      setShowEmojiPicker(false);
      if (operation.action === "create") dialog.current?.close();
      if (operation.action === "pin" && dialog.current?.open) {
        setActive(operation.id);
        setPinDraft(null);
      }
      return { status: "saved" };
    } catch (e) {
      return fail((e as Error).message);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  function send() {
    if (!draft.trim() || busy) return;
    if (thread) void submit({ action: "reply", id: thread.id, text: draft });
    else if (pinDraft)
      void submit({ action: "pin", id: pinDraft.id, image_id: pinDraft.image_id, point: pinDraft.point, text: draft }, pinDraft.stamp);
    else if (selection)
      void submit({
        action: "create",
        start: selection.start,
        end: selection.end,
        text: draft,
      });
  }
  /** Posts a transcript where V was pressed. The words are never dropped: if they can't be saved, they come back. */
  async function placeVoice(target: VoiceTarget, text: string, { signal, review }: { signal: AbortSignal; review: boolean }): Promise<string | void> {
    const wait = () => new Promise(resolve => setTimeout(resolve, 50));
    // Image marks are tied to the revision they start on, so never save underneath one.
    const marking = () => current.current.pinDraft || document.querySelector(".image-review");
    let deadline = performance.now() + 15_000;
    while (!signal.aborted && (marking() || ((writing.current || current.current.busy) && performance.now() < deadline))) {
      if (marking()) deadline = performance.now() + 15_000;
      await wait();
    }
    if (signal.aborted) return;
    // An open sheet would cover the words, so they wait for it to close, and for its close event to clear up.
    const uncovered = async () => { while (!signal.aborted && (dialog.current?.open || current.current.active)) await wait(); };
    const changed = `The note changed, so this wasn't placed: “${text}”`;
    if (current.current.content !== target.content) {
      await uncovered();
      return changed;
    }
    const result: ReviewSaveResult = review
      ? { status: "error", message: "This recording ran long. Check it before sending." }
      : await current.current.submit({ action: "create", start: target.start, end: target.end, text }, undefined, signal);
    if (signal.aborted) return;
    if (result.status === "saved") {
      const { selection: now } = current.current;
      if (now?.start === target.start && now.end === target.end && !emojiOpenRef.current && !dialog.current?.open)
        window.getSelection()?.removeAllRanges();
      return;
    }
    await uncovered();
    if (signal.aborted) return;
    if (current.current.content !== target.content) return changed;
    current.current.open("new", { left: target.x, bottom: target.y + target.size });
    setSelection(target);
    setDraft(text);
    setError(result.message);
  }
  function sendEmoji(emoji: string) {
    if (!selection || busy) return;
    void submit({ action: "create", start: selection.start, end: selection.end, text: emoji });
  }
  const writeResponses = useCallback(async (changes: ResponseChange[]) => {
    if (writing.current || !snapshot || snapshot.rev !== rev) return;
    writing.current = true;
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
      writing.current = false;
      setReactionBusy(false);
    }
  }, [snapshot, rev, onRevision, onChange, content, noteFetch]);
  function changeReaction(change: ResponseChange, persist: boolean) {
    setReactionDrafts(previous => ({ ...previous, [change.block_id]: change }));
    reactionSaveDelay.current = persist ? 0 : 350;
    setReactionError("");
  }
  useEffect(() => {
    if (busy || reactionBusy || reactionError || !snapshot || snapshot.rev !== rev) return;
    const pending = blocks.find(block => reactionDrafts[block.id]);
    if (!pending) return;
    const timer = setTimeout(() => void writeResponses([reactionDrafts[pending.id]]), reactionSaveDelay.current);
    return () => clearTimeout(timer);
  }, [blocks, busy, reactionBusy, reactionError, reactionDrafts, snapshot, rev, writeResponses]);
  return (
    <>
      {toolbar(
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
        </ToolbarButton>,
      )}
      {error && !active && (
        <p role="alert" className="mb-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="note-body">
        <div
          ref={root}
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
            if ((e.target as HTMLElement).closest(TAP_IGNORE)) { lastTouchTap.current = null; return; }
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
            if ((e.target as HTMLElement).closest("a, button, input, textarea, select, [contenteditable], [role='button']")) {
              lastTouchTap.current = null;
              return;
            }
            const now = performance.now();
            const previous = lastTouchTap.current;
            const nearby = previous && now - previous.at <= 350 && now - previous.at >= 0 &&
              Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 25 &&
              Math.abs(window.scrollX - previous.scrollX) <= 2 && Math.abs(window.scrollY - previous.scrollY) <= 2;
            lastTouchTap.current = nearby ? null : { at: now, x: e.clientX, y: e.clientY, scrollX: window.scrollX, scrollY: window.scrollY };
            if (nearby) { e.preventDefault(); void tapWord(e.clientX, e.clientY); }
          }}
        >
          <ImageReviewContext.Provider value={{
            stamp: reviewStamp,
            busy: busy || reactionBusy,
            ink: currentSnapshot?.image_review ?? [],
            threads,
            pendingPin: pinDraft,
            draw: (stroke, stamp) => submit({ action: "draw", ...stroke }, stamp),
            pin: (pin, rect) => open("new", rect, pin),
            openThread: (id, rect) => open(id, rect, null, true),
          }}>
            <ContentViewer content={content} markdown={markdown} reactionBlocks={blocks} comments={threads} responses={visibleResponses} drafts={reactionDrafts} onReaction={changeReaction} onTextFocus={setReactionTextFocused} busy={!snapshot || snapshot.rev !== rev} />
          </ImageReviewContext.Provider>
        </div>
        <CommentRail host={root} dialog={dialog} actions={actions} threads={threads}
          pending={commentsPending} activeId={active} onOpen={open} />
        <ScrollActions />
      </div>
      {/* Saving is silent on screen (screen readers still hear it); only a failure shows. */}
      {blocks.length > 0 && (reactionError
        ? <div className="reaction-status">
            <span role="status">Choices not saved</span>
            <p role="alert">{reactionError} <button type="button" onClick={() => void load()}>Refresh choices</button></p>
          </div>
        : <span role="status" className="sr-only">{reactionBusy || Object.keys(reactionDrafts).length ? "Saving choices…" : "Choices saved"}</span>)}
      {pending && !active && <span className="tap-pending" role="status" aria-label="Choosing quote" style={{ left: pending.x, top: pending.y }} />}
      {(voicePhase !== "idle" || transcribing || voiceNotice) && (() => {
        const state = voicePhase !== "idle" ? voicePhase : transcribing ? "transcribing" : "notice";
        return <div className="note-toast voice-status" data-state={state} data-tone={state === "notice" && voiceNotice?.error ? "error" : undefined} role={state === "notice" ? "alert" : "status"}>
          {state !== "notice" && <span className="voice-dot" aria-hidden="true" />}
          <span className="note-toast-message">{state === "starting" ? "Starting microphone…" : state === "recording" ? "Listening… release V to comment, Esc to cancel"
            : state === "transcribing" ? "Transcribing…" : voiceNotice?.text}</span>
        </div>;
      })()}
      <div ref={actions} className="contents">{selection && !active && (() => {
        // Desktop shows a floating group. Coarse pointers get the bottom bar.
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
          <button type="button" className="selection-action" disabled={busy} aria-label="Search emoji" aria-expanded={showEmojiPicker} onClick={() => setShowEmojiPicker(value => !value)}><Search size={20} /></button>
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
      })()}</div>
      <dialog
        ref={dialog}
        className="comment-sheet"
        aria-label={active === "list" ? "Comments" : "Comment thread"}
        onClose={() => {
          setActive(null);
          setPinDraft(null);
          setSelection(null);
          setShowEmojiPicker(false);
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
                ? thread.image_pin?.label ?? plainQuote(thread.anchor.exact)
                : pinDraft?.label ?? selection?.text ?? ""}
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
        {commentsPending && <p role="status" className="text-sm text-muted">Loading comments…</p>}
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
                    <span>{t.image_pin?.label ?? plainQuote(t.anchor.exact)}</span>
                  </span>
                  <span className="comment-body">{t.messages[0].text}</span>
                </button>
              ))}
            {!commentsPending && !threads.filter((t) => showResolved || !t.resolved).length && (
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
                {thread.image_pin ? "Outdated · Image removed" : "Outdated · Original quote"}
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
                disabled={busy || !draft.trim() || (!thread && !selection && !pinDraft)}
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
