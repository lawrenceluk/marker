import { agentValue } from "../helpers/access";
import { randomUUID } from "node:crypto";
import { devices, expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

const ALT = "Synthetic release review screen";
const NEIGHBOR_ALT = "Unmarked neighboring release screen";
const PIN_TEXT = "Clarify what Edit changes on this release.";
const TEXT_COMMENT = "Keep the release checklist before the image.";
const IMAGE_WIDTH = 960;
const IMAGE_HEIGHT = 600;
// Independently measured on public/samples/release-review.png (source pixels).
const EDIT = { left: 817, top: 382, right: 882, bottom: 417 };
const PIN = { x: (EDIT.left + EDIT.right) / 2, y: (EDIT.top + EDIT.bottom) / 2 };
const INK = [
  { x: EDIT.left - 14, y: EDIT.top - 10 },
  { x: EDIT.right + 14, y: EDIT.top - 10 },
  { x: EDIT.right + 14, y: EDIT.bottom + 10 },
  { x: EDIT.left - 14, y: EDIT.bottom + 10 },
  { x: EDIT.left - 14, y: EDIT.top - 10 },
];

type Point = { x: number; y: number };
type ImageBounds = Point & { width: number; height: number };
type ReviewSnapshot = {
  content: string;
  rev: number;
  review_note: string;
  image_review: { id: string; image_id: string; points: Point[] }[];
  comments: {
    id: string;
    image_pin?: { image_id: string; point: Point };
    messages: { author: string; text: string }[];
  }[];
};

function toScreen(image: ImageBounds, source: Point): Point {
  return {
    x: image.x + (source.x / IMAGE_WIDTH) * image.width,
    y: image.y + (source.y / IMAGE_HEIGHT) * image.height,
  };
}

function toSource(image: ImageBounds, screen: Point): Point {
  return {
    x: ((screen.x - image.x) / image.width) * IMAGE_WIDTH,
    y: ((screen.y - image.y) / image.height) * IMAGE_HEIGHT,
  };
}

function fromNormalized(point: Point): Point {
  return { x: point.x * IMAGE_WIDTH, y: point.y * IMAGE_HEIGHT };
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "element has a measurable browser bounding box").not.toBeNull();
  return box!;
}

async function seedNote(request: APIRequestContext, key: string) {
  const introduction = "Release checklist";
  const create = await request.post("/api/content", { data: { key, content: introduction } });
  await expect(create).toBeOK();
  const fixture = await request.get("/samples/release-review.png");
  await expect(fixture).toBeOK();
  const data = { key, content_type: "image/png", data_base64: (await fixture.body()).toString("base64") };
  const uploadImage = async () => {
    const upload = await request.post("/api/assets", { data });
    await expect(upload).toBeOK();
    const { asset_id: assetId } = await upload.json();
    return `marker-asset:${assetId}`;
  };
  // Same pixels and dimensions, distinct source IDs. Only the first image is marked.
  const imageId = await uploadImage();
  const neighborId = await uploadImage();
  expect(neighborId).not.toBe(imageId);
  const content = `${introduction}\n\n![${ALT}](${imageId})\n\n![${NEIGHBOR_ALT}](${neighborId})`;
  const write = await request.post("/api/content", { data: { key, content } });
  await expect(write).toBeOK();
  const { rev } = await write.json();
  const comment = await request.post("/api/comments", {
    headers: { "x-marker-agent": agentValue },
    data: {
      key,
      if_rev: rev,
      operations: [{ action: "create", start: 0, end: introduction.length, text: TEXT_COMMENT }],
    },
  });
  await expect(comment).toBeOK();
  return { content, imageId };
}

async function reviewSnapshot(request: APIRequestContext, key: string): Promise<ReviewSnapshot> {
  const response = await request.get(`/api/comments?key=${key}&status=all`);
  await expect(response).toBeOK();
  return response.json();
}

function imageOpener(page: Page, alt = ALT) {
  return page.getByRole("button", { name: `Open image: ${alt}`, exact: true });
}

async function loadedInlineImage(page: Page, alt = ALT) {
  const image = imageOpener(page, alt).locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => {
    img.scrollIntoView({ block: "center" });
    return [img.naturalWidth, img.naturalHeight];
  })).toEqual([IMAGE_WIDTH, IMAGE_HEIGHT]);
  return image;
}

async function openedReview(page: Page, alt = ALT) {
  const dialog = page.getByRole("dialog", { name: alt, exact: true });
  await expect(dialog).toBeVisible();
  const image = dialog.locator("img").and(dialog.getByAltText(alt, { exact: true }));
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([IMAGE_WIDTH, IMAGE_HEIGHT]);
  return { dialog, image };
}

async function openImage(page: Page, url: string) {
  await page.goto(url);
  await loadedInlineImage(page);
  await imageOpener(page).tap();
  return openedReview(page);
}

async function drag(page: Page, points: Point[]) {
  // Playwright WebKit exposes touch taps but no touch drag API. This drives the
  // browser's real pointer sequence with an emulated mouse, including capture.
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  for (const point of points.slice(1)) {
    await page.mouse.move(point.x, point.y, { steps: 8 });
  }
  await page.mouse.up();
}

async function panTowardEdit(page: Page, stage: Locator, image: Locator) {
  const visible = await bounds(stage);
  const center = { x: visible.x + visible.width / 2, y: visible.y + visible.height / 2 };
  // Zoom about the middle, then move the off-centre landmark into view. Bound
  // each swipe so it ends inside the stage, including on the narrow phone.
  for (let swipe = 0; swipe < 4; swipe++) {
    const box = await bounds(image);
    const landmark = toScreen(box, PIN);
    const dx = center.x - landmark.x;
    const dy = center.y - landmark.y;
    if (Math.abs(dx) < visible.width / 4 && Math.abs(dy) < visible.height / 4) break;
    await drag(page, [center, {
      x: center.x + Math.sign(dx) * Math.min(Math.abs(dx), visible.width / 3),
      y: center.y + Math.sign(dy) * Math.min(Math.abs(dy), visible.height / 3),
    }]);
  }
  const box = await bounds(image);
  for (const point of INK.map(point => toScreen(box, point))) {
    expect(point.x).toBeGreaterThan(visible.x + 12);
    expect(point.x).toBeLessThan(visible.x + visible.width - 12);
    expect(point.y).toBeGreaterThan(visible.y + 12);
    expect(point.y).toBeLessThan(visible.y + visible.height - 12);
  }
  return box;
}

async function expectStrokeOnEdit(stroke: Locator, image: Locator) {
  await expect(stroke).toBeVisible();
  await expect(stroke).not.toHaveCSS("stroke", "none");
  const imageBox = await bounds(image);
  expect(imageBox.width / imageBox.height, "rendering preserves the fixture's aspect ratio").toBeCloseTo(IMAGE_WIDTH / IMAGE_HEIGHT, 2);
  const samples = await stroke.evaluate((element: SVGGeometryElement) => {
    const matrix = element.getScreenCTM()!;
    const length = element.getTotalLength();
    return Array.from({ length: 65 }, (_, index) => {
      const point = element.getPointAtLength((index * length) / 64).matrixTransform(matrix);
      return { x: point.x, y: point.y };
    });
  });
  const points = samples.map(point => toSource(imageBox, point));
  // Check the full drawn perimeter. Even a slightly misplaced mark can look
  // plausible on this screen, so assert in source pixels rather than CSS pixels.
  for (const corner of INK.slice(0, -1)) {
    const distance = Math.min(...points.map(point => Math.hypot(point.x - corner.x, point.y - corner.y)));
    expect(distance, `ink reaches source corner ${corner.x}, ${corner.y}`).toBeLessThan(9);
  }
  expect(Math.min(...points.map(point => point.x))).toBeGreaterThan(INK[0].x - 5);
  expect(Math.max(...points.map(point => point.x))).toBeLessThan(INK[1].x + 5);
  expect(Math.min(...points.map(point => point.y))).toBeGreaterThan(INK[0].y - 5);
  expect(Math.max(...points.map(point => point.y))).toBeLessThan(INK[2].y + 5);
}

async function expectPinOnEdit(pin: Locator, imageBox: ImageBounds, view: string) {
  await expect(pin).toBeVisible();
  const pinBox = await bounds(pin);
  const source = toSource(imageBox, { x: pinBox.x + pinBox.width / 2, y: pinBox.y + pinBox.height / 2 });
  expect(Math.hypot(source.x - PIN.x, source.y - PIN.y), `${view} pin stays on the source Edit button`).toBeLessThan(6);
}

async function expectInlineReview(page: Page) {
  const image = await loadedInlineImage(page);
  const marked = imageOpener(page);
  const ink = marked.locator(".image-review-ink > *");
  const pin = marked.locator(".image-review-pin");
  await expect.poll(async () => ({ ink: await ink.count(), pins: await pin.count() }),
    { message: "the note shows a saved stroke and pin as soon as the lightbox closes" },
  ).toEqual({ ink: 1, pins: 1 });
  await expectStrokeOnEdit(ink.locator("path").last(), image);
  const imageBox = await bounds(image);
  await expectPinOnEdit(pin, imageBox, "inline");
  return imageBox;
}

test("saved image review stays on Edit inline and in a fresh iPhone WebKit lightbox", async ({
  browser, baseURL, request,
}, info) => {
  test.skip(info.project.name !== "iphone-webkit", "WebKit tablet-to-phone regression");
  const key = `image-review-geometry-${Date.now()}`;
  const url = `/?key=${key}&persist=1`;
  const { content, imageId } = await seedNote(request, key);
  const tablet = await browser.newContext({ ...devices["iPad Mini"], baseURL, ignoreHTTPSErrors: true });
  let threadId: string;
  let tabletInlineWidth: number;

  try {
    const page = await tablet.newPage();
    const { dialog, image } = await openImage(page, url);
    const stage = dialog.getByRole("region", { name: "Image review canvas" });
    const fit = await bounds(image);
    const zoom = dialog.getByRole("button", { name: "Zoom in", exact: true });
    await zoom.tap();
    await zoom.tap();
    await expect.poll(async () => (await bounds(image)).width).toBeGreaterThan(fit.width * 1.4);
    const zoomed = await panTowardEdit(page, stage, image);

    await dialog.getByRole("button", { name: "Draw", exact: true }).tap();
    await drag(page, INK.map(point => toScreen(zoomed, point)));
    const strokes = stage.locator(".image-review-ink > *");
    await expect(strokes).toHaveCount(1);
    await expectStrokeOnEdit(strokes.locator("path").last(), image);
    const drawn = await bounds(image);
    expect(drawn.x).toBeCloseTo(zoomed.x, 0);
    expect(drawn.y).toBeCloseTo(zoomed.y, 0);
    await expect.poll(async () => (await reviewSnapshot(request, key)).image_review.length).toBe(1);

    await dialog.getByRole("button", { name: "Pin", exact: true }).tap();
    const target = toScreen(await bounds(image), PIN);
    const sheet = page.getByRole("dialog", { name: "Comment thread" });
    const composer = sheet.getByRole("textbox", { name: "Comment as You" });
    await drag(page, [target, { x: target.x - 24, y: target.y }]);
    await expect(composer).toHaveCount(0);
    await page.touchscreen.tap(target.x, target.y);
    await expect(composer).toBeFocused();
    await page.keyboard.type(PIN_TEXT);
    await sheet.getByRole("button", { name: "Send comment", exact: true }).tap();
    await expect(sheet.getByText(PIN_TEXT, { exact: true })).toBeVisible();
    await expect.poll(async () => (await reviewSnapshot(request, key)).comments.length).toBe(2);
    const saved = await reviewSnapshot(request, key);
    expect(saved.content).toBe(content);
    expect(saved.image_review).toHaveLength(1);
    expect(saved.image_review[0].image_id).toBe(imageId);
    const storedInk = saved.image_review[0].points.map(fromNormalized);
    for (const corner of INK.slice(0, -1)) {
      expect(Math.min(...storedInk.map(point => Math.hypot(point.x - corner.x, point.y - corner.y)))).toBeLessThan(9);
    }
    const thread = saved.comments.find(comment => comment.image_pin);
    expect(thread?.messages).toEqual([expect.objectContaining({ author: "You", text: PIN_TEXT })]);
    expect(thread?.image_pin?.image_id).toBe(imageId);
    const storedPin = fromNormalized(thread!.image_pin!.point);
    expect(Math.hypot(storedPin.x - PIN.x, storedPin.y - PIN.y)).toBeLessThan(5);
    threadId = thread!.id;
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    await dialog.getByRole("button", { name: "Pan", exact: true }).tap();
    await page.screenshot({ path: info.outputPath("tablet-webkit-emulation.png") });
    await dialog.getByRole("button", { name: "Close image", exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    tabletInlineWidth = (await expectInlineReview(page)).width;
    await page.screenshot({ path: info.outputPath("tablet-inline-webkit-emulation.png") });
  } finally {
    await tablet.close();
  }

  const phone = await browser.newContext({ ...devices["iPhone 13"], baseURL, ignoreHTTPSErrors: true });
  try {
    const page = await phone.newPage();
    await page.goto(url);
    expect((await expectInlineReview(page)).width).toBeLessThan(tabletInlineWidth * 0.8);
    await page.reload();
    await loadedInlineImage(page, NEIGHBOR_ALT);
    const neighbor = imageOpener(page, NEIGHBOR_ALT);
    await expect(neighbor.locator(".image-review-ink > *, .image-review-pin")).toHaveCount(0);
    const inlineBox = await expectInlineReview(page);
    await page.screenshot({ path: info.outputPath("iphone-inline-webkit-emulation.png") });
    const markedPoint = toScreen(inlineBox, PIN);
    await page.touchscreen.tap(markedPoint.x, markedPoint.y);
    const { dialog, image } = await openedReview(page);
    const stage = dialog.getByRole("region", { name: "Image review canvas" });
    const fit = await bounds(image);
    const zoom = dialog.getByRole("button", { name: "Zoom in", exact: true });
    await zoom.tap();
    await zoom.tap();
    await zoom.tap();
    await expect.poll(async () => (await bounds(image)).width).toBeGreaterThan(fit.width * 1.4);
    const beforePan = await bounds(image);
    const panned = await panTowardEdit(page, stage, image);
    expect(Math.abs(panned.x - beforePan.x)).toBeGreaterThan(30);
    expect(panned.width).toBeCloseTo(beforePan.width, 0);

    const strokes = stage.locator(".image-review-ink > *");
    await expect(strokes).toHaveCount(1);
    await expectStrokeOnEdit(strokes.locator("path").last(), image);
    const pin = stage.getByRole("button", { name: /^Open pin / });
    await expect(pin).toHaveCount(1);
    await expectPinOnEdit(pin, panned, "lightbox");
    await page.screenshot({ path: info.outputPath("iphone-webkit-emulation.png") });

    await pin.tap();
    const sheet = page.getByRole("dialog", { name: "Comment thread" });
    await expect(sheet.getByText(PIN_TEXT, { exact: true })).toBeVisible();
    const reopened = await reviewSnapshot(request, key);
    expect(reopened.comments.find(comment => comment.image_pin)?.id).toBe(threadId);
    expect(reopened.image_review).toHaveLength(1);
    expect(reopened.comments).toHaveLength(2);
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    await dialog.getByRole("button", { name: "Close image", exact: true }).tap();
    await expect(page.getByRole("button", { name: "Comments (2 open)", exact: true })).toBeVisible();
    await page.locator("mark").filter({ hasText: /^Release checklist$/ }).tap();
    await expect(sheet.getByText(TEXT_COMMENT, { exact: true })).toBeVisible();
  } finally {
    await phone.close();
  }

  const viewport = { width: 1024, height: 320 };
  const shortWide = await browser.newContext({
    ...devices["iPad Mini"], viewport, screen: viewport, baseURL, ignoreHTTPSErrors: true,
  });
  try {
    const page = await shortWide.newPage();
    await page.goto(url);
    const inlineBox = await expectInlineReview(page);
    expect(inlineBox.height, "short, wide view reaches the inline 80vh image height cap").toBeCloseTo(viewport.height * 0.8, 0);
    await page.screenshot({ path: info.outputPath("short-wide-inline-webkit-emulation.png") });
  } finally {
    await shortWide.close();
  }
});

test("original preview wireframe uses the local bundle and keeps URL-keyed marks", async ({ page, request, baseURL }, info) => {
  const assetPath = "/samples/release-review.png";
  const original = `https://marker-o4l89vzq6-lawrence-luks-projects.vercel.app${assetPath}`;
  const external = `https://images.example.test${assetPath}?source=other`;
  const bundled = new URL(assetPath, baseURL);
  const alt = "Escrow release wireframe";
  const externalAlt = "Independent external image";
  const key = `legacy-preview-wireframe-${info.project.name}-${Date.now()}`;
  const content = `# Review the payout screen\n\n![${alt}](${original})\n\n![${externalAlt}](${external})\n`;
  const note = await request.post("/api/content", { data: { key, content } });
  await expect(note).toBeOK();
  const before = await reviewSnapshot(request, key);
  const normalize = ({ x, y }: Point) => ({ x: x / IMAGE_WIDTH, y: y / IMAGE_HEIGHT });
  const strokeId = randomUUID();
  const pinId = randomUUID();
  const saved = await request.post("/api/comments", {
    headers: { "x-marker-agent": agentValue },
    data: {
      key,
      if_rev: before.rev,
      review_note: before.review_note,
      operations: [
        { action: "draw", id: strokeId, image_id: original, points: INK.map(normalize) },
        { action: "pin", id: pinId, image_id: original, point: normalize(PIN), text: PIN_TEXT },
      ],
    },
  });
  await expect(saved).toBeOK();
  const seeded = await reviewSnapshot(request, key);
  expect(seeded.image_review).toMatchObject([{ id: strokeId, image_id: original }]);
  expect(seeded.comments[0]?.image_pin?.image_id).toBe(original);

  const fixture = await request.get(assetPath);
  await expect(fixture).toBeOK();
  const fixtureBody = await fixture.body();
  const blockedRequests: string[] = [];
  const externalRequests: string[] = [];
  const bundledResponses: number[] = [];
  // Intercept every cross-origin request. The legacy preview is deliberately unreachable.
  await page.route(url => url.origin !== bundled.origin, async route => {
    const url = route.request().url();
    if (url === external) {
      externalRequests.push(url);
      await route.fulfill({ status: 200, contentType: "image/png", body: fixtureBody });
      return;
    }
    blockedRequests.push(url);
    await route.abort();
  });
  page.on("response", response => {
    if (response.url() === bundled.href && response.request().resourceType() === "image") {
      bundledResponses.push(response.status());
    }
  });

  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("heading", { name: "Review the payout screen" })).toBeVisible();
  // The old build renders a role=img placeholder with the same accessible name.
  const wireframe = page.getByRole("img", { name: alt, exact: true });
  await expect.poll(
    () => wireframe.evaluate(element => element instanceof HTMLImageElement
      ? [element.naturalWidth, element.naturalHeight]
      : element.textContent?.trim()),
    { message: "the original preview URL renders the bundled wireframe" },
  ).toEqual([IMAGE_WIDTH, IMAGE_HEIGHT]);
  await expect(wireframe).toHaveJSProperty("currentSrc", bundled.href);
  expect(bundledResponses).toContain(200);
  expect(blockedRequests).toEqual([]);

  const externalImage = await loadedInlineImage(page, externalAlt);
  await expect(externalImage).toHaveJSProperty("currentSrc", external);
  expect(externalRequests.length).toBeGreaterThan(0);
  await expect(imageOpener(page, externalAlt).locator(".image-review-ink, .image-review-pin")).toHaveCount(0);

  await page.reload();
  const inline = await loadedInlineImage(page, alt);
  const opener = imageOpener(page, alt);
  await expect(inline).toHaveJSProperty("currentSrc", bundled.href);
  await expectStrokeOnEdit(opener.locator(".image-review-ink path").last(), inline);
  await expectPinOnEdit(opener.locator(".image-review-pin"), await bounds(inline), "legacy URL inline");
  if (info.project.name === "chromium") {
    const preview = page.locator(".rail-card").filter({ hasText: PIN_TEXT });
    const point = await bounds(opener.locator(".image-review-pin"));
    await expect.poll(async () => (await bounds(preview)).y).toBeCloseTo(point.y + point.height / 2, 0);
    await preview.click();
    const thread = page.getByRole("dialog", { name: "Comment thread" });
    await expect(thread).toContainText(PIN_TEXT);
    expect((await bounds(thread)).x).toBeGreaterThan((await bounds(inline)).x + (await bounds(inline)).width);
    await page.keyboard.press("Escape");
  }
  await opener.screenshot({ path: info.outputPath("legacy-wireframe-inline.png") });
  if (info.project.name === "iphone-webkit") await opener.tap();
  else await opener.click();

  const { dialog, image } = await openedReview(page, alt);
  await expect(image).toHaveJSProperty("currentSrc", bundled.href);
  await expectStrokeOnEdit(dialog.locator(".image-review-ink path").last(), image);
  const pin = dialog.getByRole("button", { name: /^Open pin / });
  await expectPinOnEdit(pin, await bounds(image), "legacy URL lightbox");
  if (info.project.name === "iphone-webkit") await pin.tap();
  else await pin.click();
  await expect(page.getByRole("dialog", { name: "Comment thread" }).getByText(PIN_TEXT, { exact: true })).toBeVisible();
  await expect(page.locator(".comment-sheet")).not.toHaveAttribute("data-reader-thread");
  expect(blockedRequests).toEqual([]);

  const reopened = await reviewSnapshot(request, key);
  expect(reopened.content).toBe(content);
  expect(reopened.image_review).toEqual(seeded.image_review);
  expect(reopened.comments).toEqual(seeded.comments);
});

type KeyboardViewport = {
  offsetLeft: number;
  offsetTop: number;
  width: number;
  height: number;
  innerHeight: number;
};

// Headless WebKit has a real layout viewport but no iOS software keyboard.
// Replace just the reported metrics on its native VisualViewport EventTarget.
async function installKeyboardModel(page: Page) {
  await page.addInitScript(() => {
    const view = window.visualViewport!;
    const properties = ["offsetLeft", "offsetTop", "width", "height"] as const;
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    window.addEventListener("qa-keyboard-viewport", event => {
      const { metrics, change } = (event as CustomEvent<{
        metrics: KeyboardViewport | null;
        change: "resize" | "scroll";
      }>).detail;
      if (metrics) {
        for (const property of properties) {
          Object.defineProperty(view, property, { configurable: true, value: metrics[property] });
        }
        Object.defineProperty(window, "innerHeight", { configurable: true, value: metrics.innerHeight });
      } else {
        for (const property of properties) Reflect.deleteProperty(view, property);
        if (innerHeight) Object.defineProperty(window, "innerHeight", innerHeight);
        else Reflect.deleteProperty(window, "innerHeight");
      }
      view.dispatchEvent(new Event(change));
    });
  });
}

async function modelKeyboard(page: Page, metrics: KeyboardViewport | null, change: "resize" | "scroll" = "resize") {
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("qa-keyboard-viewport", { detail })), { metrics, change });
}

async function pinComposerGeometry(sheet: Locator) {
  return sheet.evaluate(element => {
    const view = window.visualViewport!;
    const viewport = {
      x: view.offsetLeft, y: view.offsetTop,
      right: view.offsetLeft + view.width, bottom: view.offsetTop + view.height,
    };
    function measure(selector: string) {
      const target = element.querySelector(selector)!;
      const { x, y, width, height, right, bottom } = target.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return {
        x, y, right, bottom, center,
        inside: width > 0 && height > 0 && x >= viewport.x - 1 && y >= viewport.y - 1 &&
          right <= viewport.right + 1 && bottom <= viewport.bottom + 1,
        hit: target.contains(document.elementFromPoint(center.x, center.y)),
      };
    }
    return {
      viewport,
      layoutHeight: document.documentElement.clientHeight,
      reportedInnerHeight: window.innerHeight,
      sheetBottom: element.getBoundingClientRect().bottom,
      input: measure("textarea"),
      send: measure('button[type="submit"]'),
    };
  });
}

test("mobile pin composer stays usable within the keyboard-reduced visual viewport", async ({ page, request }, info) => {
  test.skip(info.project.name !== "iphone-webkit", "iPhone WebKit with modeled software keyboard metrics");
  const key = `pin-composer-viewport-${Date.now()}`;
  const url = `/?key=${key}&persist=1`;
  const message = "Check the payout account before release.";
  await seedNote(request, key);
  await installKeyboardModel(page);
  const portrait = page.viewportSize()!;
  const { dialog, image } = await openImage(page, url);
  await dialog.getByRole("button", { name: "Pin", exact: true }).tap();
  const target = toScreen(await bounds(image), PIN);
  await page.touchscreen.tap(target.x, target.y);
  const sheet = page.getByRole("dialog", { name: "Comment thread" });
  const input = sheet.getByRole("textbox", { name: "Comment as You" });
  const send = sheet.getByRole("button", { name: "Send comment", exact: true });
  await expect(input).toBeFocused();
  const full = await pinComposerGeometry(sheet);

  async function expectUsable(step: string) {
    let current!: Awaited<ReturnType<typeof pinComposerGeometry>>;
    try {
      await expect.poll(async () => {
        current = await pinComposerGeometry(sheet);
        // On rotation WebKit can expose portrait metrics a frame before the
        // resize handler moves the sheet. Its old controls still pass hit tests.
        return { ...current, bottomGap: current.viewport.bottom - current.sheetBottom };
      }, { message: step }).toMatchObject({
        bottomGap: expect.closeTo(0, 0), input: { inside: true, hit: true }, send: { inside: true, hit: true },
      });
    } finally {
      await info.attach(step, { contentType: "application/json", body: JSON.stringify(current, null, 2) });
    }
    return current;
  }

  const keyboard = { offsetLeft: 0, offsetTop: 64, width: portrait.width, height: 320, innerHeight: 384 };
  await modelKeyboard(page, keyboard);
  const shrunk = await expectUsable("portrait keyboard with visible innerHeight and a taller layout viewport");
  expect(shrunk.layoutHeight).toBe(full.layoutHeight);
  expect(shrunk.layoutHeight - shrunk.reportedInnerHeight).toBeGreaterThan(200);
  await expect(input).toBeFocused();
  await page.keyboard.type(message.slice(0, 16));
  await expect(input).toHaveValue(message.slice(0, 16));

  await modelKeyboard(page, { ...keyboard, offsetTop: 24, innerHeight: 344 }, "scroll");
  await expectUsable("visual viewport scroll while typing");
  await expect(input).toBeFocused();

  await page.setViewportSize({ width: portrait.height, height: portrait.width });
  const landscape = { offsetLeft: 18, offsetTop: 28, width: portrait.height - 36, height: 168, innerHeight: 196 };
  await modelKeyboard(page, landscape);
  await expectUsable("phone landscape with the keyboard visible");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(message.slice(0, 16));

  await input.blur();
  await modelKeyboard(page, null);
  await page.setViewportSize(portrait);
  await expect(input).not.toBeFocused();
  const restored = await expectUsable("full portrait viewport after blur");
  expect(restored.viewport.bottom).toBe(full.viewport.bottom);
  expect(restored.sheetBottom).toBeCloseTo(full.sheetBottom, 0);

  await input.tap();
  await modelKeyboard(page, keyboard);
  await page.keyboard.type(message.slice(16));
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(message);
  await expect(send).toBeEnabled();
  const ready = await expectUsable("send from the keyboard-reduced viewport");
  await page.touchscreen.tap(ready.send.center.x, ready.send.center.y);
  await expect(sheet.getByText(message, { exact: true })).toBeVisible();
  await expect.poll(async () => (await reviewSnapshot(request, key)).comments.find(thread => thread.image_pin)?.messages[0]?.text)
    .toBe(message);

  await modelKeyboard(page, null);
  await sheet.getByRole("button", { name: "Close", exact: true }).tap();
  await dialog.getByRole("button", { name: "Close image", exact: true }).tap();
  const reopened = await openImage(page, url);
  await reopened.dialog.getByRole("button", { name: /^Open pin / }).tap();
  await expect(sheet.getByText(message, { exact: true })).toBeVisible();
});
