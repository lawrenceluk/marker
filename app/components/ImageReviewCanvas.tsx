"use client";

import { createContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Hand, MapPin, Minus, Pencil, Plus, X } from "lucide-react";
import type { LocatedThread } from "../lib/comments";
import { MAX_STROKE_POINTS, type ImagePoint, type ImageStroke } from "../lib/image-review";
import { FIT_CAMERA, MAX_IMAGE_ZOOM, imagePlane, moveCamera, pointOnImage, type Camera, type Size } from "../lib/image-review-camera";

export type ReviewStamp = { rev: number; note: string };
export type ReviewSaveResult = { status: "saved" } | { status: "error" | "conflict"; message: string };
export type ReviewPinDraft = { id: string; image_id: string; point: ImagePoint; label: string; stamp: ReviewStamp };
type ReviewContext = {
  stamp: ReviewStamp | null;
  busy: boolean;
  ink: ImageStroke[];
  threads: LocatedThread[];
  pendingPin: ReviewPinDraft | null;
  draw: (stroke: ImageStroke, stamp: ReviewStamp) => Promise<ReviewSaveResult>;
  pin: (pin: ReviewPinDraft, rect: { left: number; bottom: number }) => void;
  openThread: (id: string, rect: DOMRect) => void;
};
export const ImageReviewContext = createContext<ReviewContext | null>(null);

type Mode = "pan" | "draw" | "pin";
type MarkGesture =
  | { type: "draw"; id: number; points: ImagePoint[]; stamp: ReviewStamp }
  | { type: "pin"; id: number; start: ImagePoint; stamp: ReviewStamp };
const modes = [
  { id: "pan", label: "Pan", Icon: Hand },
  { id: "draw", label: "Draw", Icon: Pencil },
  { id: "pin", label: "Pin", Icon: MapPin },
] as const;

function distance(a: ImagePoint, b: ImagePoint) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}
function midpoint(a: ImagePoint, b: ImagePoint): ImagePoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function addPoint(points: ImagePoint[], point: ImagePoint) {
  const last = points[points.length - 1];
  if (last.x === point.x && last.y === point.y) return;
  if (points.length === MAX_STROKE_POINTS) {
    // Keep the whole gesture within the point budget, including its end.
    const reduced = points.filter((_, index) => index % 2 === 0);
    points.splice(0, points.length, ...reduced, last);
  }
  points.push(point);
}

function Ink({ points, image }: { points: ImagePoint[]; image: Size }) {
  const coords = points.map(point => [point.x * image.width, point.y * image.height]);
  const weight = Math.max(Math.min(image.width, image.height) * 0.005, 0.5);
  if (coords.length === 1) {
    const [[cx, cy]] = coords;
    return <circle cx={cx} cy={cy} r={weight / 2} fill="#ffd166" stroke="#292420" strokeWidth={weight / 3} />;
  }
  const path = coords.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} stroke="#292420" strokeWidth={weight * 1.65} />
    <path d={path} stroke="#ffd166" strokeWidth={weight} />
  </g>;
}

/** Both views project saved marks onto the same image. Only the canvas owns input. */
export function ImageReviewMarks({ image, imageId, review, mode, pending, live }: {
  image: Size;
  imageId: string;
  review: ReviewContext;
  mode?: Mode;
  pending?: ImageStroke;
  live?: ImagePoint[] | null;
}) {
  const pins = review.threads.filter(thread => thread.image_pin?.image_id === imageId);
  const savedInk = review.ink.filter(stroke => stroke.image_id === imageId);
  return <>
    {(savedInk.length > 0 || pending || live) && <svg className="image-review-ink" viewBox={`0 0 ${image.width} ${image.height}`} aria-hidden="true">
      {savedInk.map(stroke => <Ink key={stroke.id} points={stroke.points} image={image} />)}
      {pending && !savedInk.some(stroke => stroke.id === pending.id) && <Ink points={pending.points} image={image} />}
      {live && <Ink points={live} image={image} />}
    </svg>}
    {pins.map((thread, index) => {
      const point = thread.image_pin!.point;
      const appearance = {
        className: "image-review-pin",
        "data-resolved": thread.resolved || undefined,
        style: { left: `${point.x * 100}%`, top: `${point.y * 100}%` },
      };
      const label = <span>{index + 1}</span>;
      return mode
        ? <button type="button" key={thread.id} {...appearance} disabled={mode !== "pan"}
            aria-label={`Open pin ${index + 1} comment${thread.resolved ? " (resolved)" : ""}`}
            onClick={event => review.openThread(thread.id, event.currentTarget.getBoundingClientRect())}>{label}</button>
        : <span key={thread.id} {...appearance} data-pin-thread={thread.id} aria-hidden="true">{label}</span>;
    })}
  </>;
}

export function ImageReviewCanvas({ src, alt, imageId, review, onClose }: {
  src: string;
  alt: string;
  imageId: string;
  review: ReviewContext;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>("pan");
  const [image, setImage] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewport, setViewport] = useState<Size | null>(null);
  const [camera, setCamera] = useState(FIT_CAMERA);
  const cameraRef = useRef(FIT_CAMERA);
  const contacts = useRef(new Map<number, ImagePoint>());
  const gesture = useRef<MarkGesture | null>(null);
  const pinTap = useRef<{ point: ImagePoint; stamp: ReviewStamp } | null>(null);
  const [live, setLive] = useState<ImagePoint[] | null>(null);
  const [pending, setPending] = useState<{ stroke: ImageStroke; stamp: ReviewStamp } | null>(null);
  const [saveResult, setSaveResult] = useState<ReviewSaveResult | null>(null);
  const [saving, setSaving] = useState(false);
  const plane = image && viewport && imagePlane(image, viewport, camera);
  const canMark = Boolean(plane && !failed && review.stamp && !review.busy && !pending);

  function stopGesture() {
    gesture.current = null;
    setLive(null);
  }

  useEffect(() => {
    const element = stage.current!;
    if (!dialog.current?.open) dialog.current?.showModal();
    function measure() {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      stopGesture();
      pinTap.current = null;
      contacts.current.clear();
      setViewport({ width, height });
    }
    function blur() {
      stopGesture();
      pinTap.current = null;
      contacts.current.clear();
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    window.addEventListener("blur", blur);
    return () => {
      resize.disconnect();
      window.removeEventListener("blur", blur);
    };
  }, []);

  function updateCamera(next: Camera) {
    cameraRef.current = next;
    setCamera(next);
  }
  function adjust(from: ImagePoint, to: ImagePoint, factor = 1) {
    if (image && viewport) updateCamera(moveCamera(image, viewport, cameraRef.current, from, to, factor));
  }
  function zoom(factor: number, at?: ImagePoint) {
    if (!viewport) return;
    stopGesture();
    const center = at ?? { x: viewport.width / 2, y: viewport.height / 2 };
    adjust(center, center, factor);
  }

  useEffect(() => {
    const element = stage.current!;
    function wheel(event: WheelEvent) {
      if (!image || !viewport) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1;
      stopGesture();
      const focal = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = Math.exp(-Math.max(-300, Math.min(300, event.deltaY * units)) / 350);
      updateCamera(moveCamera(image, viewport, cameraRef.current, focal, focal, factor));
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [image, viewport]);

  function changeMode(next: Mode) {
    stopGesture();
    pinTap.current = null;
    contacts.current.clear();
    setMode(next);
  }
  function local(event: PointerEvent<HTMLDivElement>): ImagePoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function placePin(point: ImagePoint, client: { left: number; bottom: number }, stamp: ReviewStamp) {
    changeMode("pan");
    review.pin({ id: crypto.randomUUID(), image_id: imageId, point, label: alt || "Image", stamp }, client);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    pinTap.current = null;
    if (!plane || failed || event.button !== 0 || (event.target as Element).closest("button")) return;
    const at = local(event);
    const pointers = contacts.current;
    pointers.set(event.pointerId, at);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (mode === "pan") return;
    if (pointers.size !== 1) {
      stopGesture();
      return;
    }
    const point = pointOnImage(plane, at);
    if (!canMark || !review.stamp || !point) return;
    if (mode === "pin") {
      gesture.current = { type: "pin", id: event.pointerId, start: at, stamp: review.stamp };
    } else {
      gesture.current = { type: "draw", id: event.pointerId, points: [point], stamp: review.stamp };
      setLive([point]);
    }
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const pointers = contacts.current;
    const previous = pointers.get(event.pointerId);
    if (!previous || !plane) return;
    const at = local(event);
    pointers.set(event.pointerId, at);
    if (mode === "pan") {
      if (pointers.size === 1) adjust(previous, at);
      if (pointers.size === 2) {
        const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1];
        adjust(midpoint(previous, other), midpoint(at, other), distance(at, other) / Math.max(1, distance(previous, other)));
      }
      return;
    }
    const active = gesture.current;
    if (active?.id !== event.pointerId) return;
    if (active.type === "pin") {
      if (distance(active.start, at) > 8) stopGesture();
    } else {
      addPoint(active.points, pointOnImage(plane, at, true)!);
      setLive([...active.points]);
    }
  }
  function pointerCancel(event: PointerEvent<HTMLDivElement>) {
    contacts.current.delete(event.pointerId);
    if (gesture.current?.id === event.pointerId) stopGesture();
  }
  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    contacts.current.delete(event.pointerId);
    const active = gesture.current;
    if (active?.id !== event.pointerId || !plane) return;
    stopGesture();
    const at = local(event);
    if (active.type === "pin") {
      const point = pointOnImage(plane, at);
      if (point && distance(active.start, at) <= 8) pinTap.current = { point, stamp: active.stamp };
    } else {
      addPoint(active.points, pointOnImage(plane, at, true)!);
      const next = { stroke: { id: crypto.randomUUID(), image_id: imageId, points: active.points }, stamp: active.stamp };
      setPending(next);
      void save(next);
    }
  }
  function clickSurface(event: MouseEvent<HTMLDivElement>) {
    const tap = pinTap.current;
    pinTap.current = null;
    if (!tap || mode !== "pin" || (event.target as Element).closest("button")) return;
    // Open from the compatibility click so iPad WebKit keeps focus on the composer.
    placePin(tap.point, { left: event.clientX, bottom: event.clientY }, tap.stamp);
  }
  async function save(mark: NonNullable<typeof pending>) {
    setSaving(true);
    setSaveResult(null);
    const result = await review.draw(mark.stroke, mark.stamp);
    setSaveResult(result);
    if (result.status === "saved") setPending(null);
    setSaving(false);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !viewport || !plane) return;
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    const shifts: Record<string, ImagePoint | undefined> = {
      ArrowLeft: { x: 48, y: 0 },
      ArrowRight: { x: -48, y: 0 },
      ArrowUp: { x: 0, y: 48 },
      ArrowDown: { x: 0, y: -48 },
    };
    const shift = shifts[event.key];
    if (shift) {
      stopGesture();
      adjust(center, { x: center.x + shift.x, y: center.y + shift.y });
    } else if (event.key === "+" || event.key === "=") zoom(1.5);
    else if (event.key === "-") zoom(1 / 1.5);
    else if (event.key === "0") {
      stopGesture();
      updateCamera(FIT_CAMERA);
    }
    else if (event.key === "Enter" && mode === "pin" && canMark && review.stamp) {
      const rect = event.currentTarget.getBoundingClientRect();
      const point = pointOnImage(plane, center);
      if (point) placePin(point, { left: rect.left + center.x, bottom: rect.top + center.y }, review.stamp);
    } else return;
    event.preventDefault();
  }

  return createPortal(<dialog ref={dialog} className="note-lightbox image-review" aria-label={alt || "Image"} onClose={onClose}>
    <div className="image-review-toolbar" role="group" aria-label="Image review tools">
      <div className="image-review-group" role="group" aria-label="Gesture mode">
        {modes.map(({ id, label, Icon }) => <button type="button" key={id} aria-pressed={mode === id}
          disabled={id !== "pan" && (!plane || failed || !review.stamp)} onClick={() => changeMode(id)}>
          <Icon size={18} aria-hidden="true" />{label}
        </button>)}
      </div>
      <div className="image-review-group" role="group" aria-label="Image zoom">
        <button type="button" aria-label="Zoom out" disabled={!plane || camera.zoom <= 1} onClick={() => zoom(1 / 1.5)}><Minus size={18} aria-hidden="true" /></button>
        <button type="button" aria-label="Fit image" disabled={!plane} onClick={() => { stopGesture(); updateCamera(FIT_CAMERA); }}>{Math.round(camera.zoom * 100)}%</button>
        <button type="button" aria-label="Zoom in" disabled={!plane || camera.zoom >= MAX_IMAGE_ZOOM} onClick={() => zoom(1.5)}><Plus size={18} aria-hidden="true" /></button>
      </div>
      <button type="button" className="image-review-close" aria-label="Close image" onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
    </div>
    <div ref={stage} className="image-review-surface" role="region" aria-label="Image review canvas" tabIndex={0}
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + - 0 Enter"
      data-mode={mode} onKeyDown={keyDown} onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={pointerUp} onClick={clickSurface} onPointerCancel={pointerCancel} onLostPointerCapture={pointerCancel} onContextMenu={event => event.preventDefault()}>
      <div className="image-review-plane" style={plane ?? { visibility: "hidden" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- presigned or external URL */}
        <img src={src} alt={alt} draggable={false} referrerPolicy="no-referrer"
          onLoad={event => {
            setFailed(false);
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height) setImage({ width, height });
          }}
          onError={() => { setFailed(true); setImage(null); }} />
        {image && <>
          <ImageReviewMarks image={image} imageId={imageId} review={review} mode={mode} pending={pending?.stroke} live={live} />
          {review.pendingPin?.image_id === imageId && <span className="image-review-pin image-review-pin-draft" aria-hidden="true"
            style={{ left: `${review.pendingPin.point.x * 100}%`, top: `${review.pendingPin.point.y * 100}%` }}><span><MapPin size={12} /></span></span>}
        </>}
      </div>
      {(!image || failed) && <p className="image-review-message" role="status">{failed ? "Image unavailable" : "Loading image…"}</p>}
    </div>
    <div className="image-review-feedback">
      {saving ? <p role="status">Saving ink…</p> : pending && saveResult && saveResult.status !== "saved" ? <>
        <p role="alert">{saveResult.message}</p>
        {saveResult.status === "error" && <button type="button" onClick={() => void save(pending)}>Retry save</button>}
        <button type="button" onClick={() => { setPending(null); setSaveResult(null); }}>Discard unsaved ink</button>
      </> : image && <p role="status">{!review.stamp ? "Image marks unavailable until comments load." :
        mode === "pin" ? "Tap the image to start a comment. Press Enter to pin the center." :
        mode === "draw" ? "Draw on the image. Ink saves when you lift." :
        "Drag to pan or pinch to zoom."}</p>}
    </div>
  </dialog>, document.body);
}
