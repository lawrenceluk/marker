export const ASSET_SCHEME = "marker-asset:";
const ASSET_ID = /^[A-Za-z0-9_-]{22}$/;
const MARK_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const MAX_STROKE_POINTS = 512;
const MAX_STROKES = 200;
const MAX_INK_BYTES = 128 * 1024;

export type ImagePoint = { x: number; y: number };
export type ImagePin = { image_id: string; point: ImagePoint; label: string };
export type ImageStroke = { id: string; image_id: string; points: ImagePoint[] };
export type ImageOperation =
  | ({ action: "draw" } & ImageStroke)
  | { action: "pin"; id: string; image_id: string; point: ImagePoint; text: string };

export function imageAssetId(src: string | undefined): string | null {
  const id = src?.startsWith(ASSET_SCHEME) ? src.slice(ASSET_SCHEME.length) : "";
  return ASSET_ID.test(id) ? id : null;
}

/** External images load over HTTPS only. */
export function externalImageSrc(src: string): string | null {
  try {
    const url = new URL(src);
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.protocol === "https:") return url.href;
  } catch {}
  return null;
}

/** Signed asset URLs are transport only. Identical sources in one note share marks. */
export function reviewImageId(src: string): string | null {
  if (imageAssetId(src)) return src;
  const external = externalImageSrc(src);
  return external && external.length <= 4096 ? external : null;
}

export function quantizePoint({ x, y }: ImagePoint): ImagePoint {
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
}

function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function parseImagePoint(value: unknown): ImagePoint {
  if (!value || typeof value !== "object" || !("x" in value) || !("y" in value) ||
    !coordinate(value.x) || !coordinate(value.y))
    throw new Error("Image coordinates must be between 0 and 1");
  return quantizePoint({ x: value.x, y: value.y });
}

export function parseMarkId(value: unknown): string {
  if (typeof value !== "string" || !MARK_ID.test(value)) throw new Error("Invalid image mark ID");
  return value;
}

export function drawStroke(strokes: ImageStroke[], id: string, imageId: string, points: unknown): void {
  if (!Array.isArray(points) || points.length === 0 || points.length > MAX_STROKE_POINTS)
    throw new Error("Invalid number of points in stroke");
  const stroke = { id, image_id: imageId, points: points.map(parseImagePoint) };
  const existing = strokes.find(item => item.id === id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(stroke)) throw new Error("Image mark ID already used");
    return;
  }
  if (strokes.length >= MAX_STROKES) throw new Error("Maximum 200 ink strokes per note");
  strokes.push(stroke);
}

export function validateInkSize(strokes: ImageStroke[]) {
  if (new TextEncoder().encode(JSON.stringify(strokes)).length > MAX_INK_BYTES)
    throw new Error("Ink exceeds 128 KiB limit");
}
