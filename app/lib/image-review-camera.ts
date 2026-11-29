import { quantizePoint, type ImagePoint } from "./image-review";

export type Size = { width: number; height: number };
export type Plane = Size & { left: number; top: number };
export type Camera = { zoom: number; center: ImagePoint };
export const FIT_CAMERA: Camera = { zoom: 1, center: { x: 0.5, y: 0.5 } };
export const MAX_IMAGE_ZOOM = 8;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function clampCenter(value: number, viewport: number, image: number) {
  const half = Math.min(0.5, viewport / image / 2);
  return clamp(value, half, 1 - half);
}

export function imagePlane(image: Size, viewport: Size, camera: Camera): Plane {
  const scale = Math.min(viewport.width / image.width, viewport.height / image.height) * camera.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  return {
    width,
    height,
    left: viewport.width / 2 - clampCenter(camera.center.x, viewport.width, width) * width,
    top: viewport.height / 2 - clampCenter(camera.center.y, viewport.height, height) * height,
  };
}

function imageCoordinates(plane: Plane, point: ImagePoint): ImagePoint {
  return { x: (point.x - plane.left) / plane.width, y: (point.y - plane.top) / plane.height };
}

export function pointOnImage(plane: Plane, point: ImagePoint, clampToEdge = false): ImagePoint | null {
  const { x, y } = imageCoordinates(plane, point);
  if (!clampToEdge && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return quantizePoint({ x: clamp(x, 0, 1), y: clamp(y, 0, 1) });
}

/** Move the source pixel under the old focal point to the new focal point. */
export function moveCamera(image: Size, viewport: Size, camera: Camera, from: ImagePoint, to: ImagePoint, factor = 1): Camera {
  const anchor = imageCoordinates(imagePlane(image, viewport, camera), from);
  const zoom = clamp(camera.zoom * factor, 1, MAX_IMAGE_ZOOM);
  const { width, height } = imagePlane(image, viewport, { ...camera, zoom });
  return {
    zoom,
    center: {
      x: clampCenter(anchor.x + (viewport.width / 2 - to.x) / width, viewport.width, width),
      y: clampCenter(anchor.y + (viewport.height / 2 - to.y) / height, viewport.height, height),
    },
  };
}
