import assert from "node:assert/strict";
import { test } from "node:test";
import { applyImageReview, locateThreads } from "../app/lib/comments";
import { MAX_STROKE_POINTS, reviewImageId, type ImageOperation } from "../app/lib/image-review";
import { FIT_CAMERA, imagePlane, moveCamera, pointOnImage } from "../app/lib/image-review-camera";
import { noteReviewImages } from "../app/lib/note-review-images";
import { remapComments } from "../app/lib/remap-comments";

const uploaded = "marker-asset:WKLBSZ3UJgWykqFHyXM2qQ";
const external = "https://example.test/wireframe.png?view=full#frame";
const id = crypto.randomUUID();

test("review identities match rendered images including Markdown references", () => {
  const content = [
    "---",
    'image: "![Metadata](https://example.test/metadata.png)"',
    "---",
    "",
    "![Mockup][frame]",
    `![Upload](${uploaded})`,
    "![Same source](https://EXAMPLE.TEST/wireframe.png?view=full#frame)",
    "",
    "[frame]: http://example.test/wireframe.png?view=full#frame",
    "",
    "`![Code](https://example.test/code.png)`",
    "![Bad upload](marker-asset:missing)",
    "![Not an image](marker-embed:WKLBSZ3UJgWykqFHyXM2qQ)",
    "![Insecure scheme](data:image/png;base64,eA==)",
  ].join("\n");
  const images = noteReviewImages(content);
  assert.deepEqual([...images.keys()], [external, uploaded]);
  const image = images.get(external)!;
  assert.equal(content.slice(image.start, image.end), "![Mockup][frame]");
  assert.equal(image.label, "Mockup");
  assert.equal(reviewImageId("http://EXAMPLE.test:443/wireframe.png?view=full#frame"), external);
  assert.notEqual(reviewImageId(external.replace("#frame", "#alternate")), external);
});

test("pin is a normal thread and follows its source through edits", () => {
  const point = { x: 0.111111, y: 1 };
  const original = `Before\n\n![Example](${uploaded})\n`;
  const pin: ImageOperation = { action: "pin", id, image_id: uploaded, point, text: "First" };
  const stroke: ImageOperation = { action: "draw", id: crypto.randomUUID(), image_id: uploaded, points: [point] };
  const { comments, ink } = applyImageReview(original, [], [], [pin, stroke], 1, "You");
  assert.equal(comments[0].id, id);
  assert.equal(comments[0].messages[0].text, "First");
  assert.deepEqual(comments[0].image_pin?.point, { x: 0.1111, y: 1 });
  assert.deepEqual(ink[0].points, [{ x: 0.1111, y: 1 }]);
  const retried = applyImageReview(original, comments, ink, [pin, stroke], 2, "You");
  assert.deepEqual(retried, { comments, ink });
  const moved = `After and moved\n\n![Caption edited](${uploaded})\n`;
  assert.deepEqual(locateThreads(moved, remapComments(original, moved, comments))[0].location,
    { state: "attached", start: moved.indexOf("!"), end: moved.length - 1, text: "Example" });
  const replaced = moved.replace(uploaded, external);
  assert.equal(locateThreads(replaced, remapComments(moved, replaced, comments))[0].location.state, "outdated");
  assert.equal(locateThreads(moved, comments)[0].location.state, "attached");
});

test("review validates membership, points, and the entire batch", () => {
  const content = `![Example](${uploaded})`;
  const stroke = { action: "draw", id, image_id: uploaded, points: [{ x: 0, y: 1 }] };
  assert.throws(() => applyImageReview(content, [], [], [{ ...stroke, image_id: external }], 1, "You"), /not in this note/);
  assert.throws(() => applyImageReview(content, [], [], [{ ...stroke, id: "invalid" }], 1, "You"), /Invalid image mark ID/);
  assert.throws(() => applyImageReview(content, [], [], [{ ...stroke, points: Array(MAX_STROKE_POINTS + 1).fill(stroke.points[0]) }], 1, "You"), /number of points/);
  for (const x of [-0.01, 1.01, Infinity, "0.5", null]) {
    const ink = [];
    assert.throws(() => applyImageReview(content, [], ink, [stroke, { ...stroke, points: [{ x, y: 0 }] }], 1, "You"), /coordinates/);
    assert.deepEqual(ink, []);
  }
  const { ink } = applyImageReview(content, [], [], [stroke], 1, "You");
  assert.throws(() => applyImageReview(content, [], ink, [{ ...stroke, points: [{ x: 1, y: 1 }] }], 1, "You"), /already used/);
});

test("image coordinates survive fitting, zooming, panning, and rotation", () => {
  const image = { width: 1000, height: 500 };
  const landscape = { width: 800, height: 600 };
  const portrait = { width: 480, height: 800 };
  const fitted = imagePlane(image, landscape, FIT_CAMERA);
  assert.deepEqual(fitted, { width: 800, height: 400, left: 0, top: 100 });
  assert.equal(pointOnImage(fitted, { x: 50, y: 50 }), null);
  const from = { x: 350, y: 280 };
  const to = { x: 400, y: 300 };
  const anchor = pointOnImage(fitted, from);
  const camera = moveCamera(image, landscape, FIT_CAMERA, from, to, 3);
  assert.deepEqual(pointOnImage(imagePlane(image, landscape, camera), to), anchor);
  const panned = moveCamera(image, landscape, camera, to, { x: 440, y: 330 });
  assert.deepEqual(pointOnImage(imagePlane(image, landscape, panned), { x: 440, y: 330 }), anchor);
  const rotated = imagePlane(image, portrait, panned);
  const rendered = {
    x: rotated.left + rotated.width * anchor!.x,
    y: rotated.top + rotated.height * anchor!.y,
  };
  assert.deepEqual(pointOnImage(rotated, rendered), anchor);
  assert.equal(moveCamera(image, landscape, camera, from, to, 100).zoom, 8);
  assert.deepEqual(pointOnImage(fitted, { x: -50, y: 700 }, true), { x: 0, y: 1 });
});
