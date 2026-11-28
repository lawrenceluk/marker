import { expect, test } from "@playwright/test";

test("two-finger gestures zoom in Pan and cancel a mark in Draw or Pin", async ({ page, baseURL, request }, info) => {
  test.skip(info.project.name !== "chromium", "Chromium exposes multi-touch browser input");
  const key = `image-review-touch-${Date.now()}`;
  const content = `![Release screen](${baseURL}/samples/release-review.png)`;
  await expect(await request.post("/api/content", { data: { key, content } })).toBeOK();
  await page.goto(`/?key=${key}&persist=1`);
  await page.getByRole("button", { name: "Open image: Release screen" }).click();
  const dialog = page.getByRole("dialog", { name: "Release screen" });
  const stage = dialog.getByRole("region", { name: "Image review canvas" });
  const image = dialog.getByAltText("Release screen");
  const draw = dialog.getByRole("button", { name: "Draw", exact: true });
  await expect(draw).toBeEnabled();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const box = (await stage.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const finger = (id: number, dx: number) => ({ id, x: x + dx, y });
  async function pinch() {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger(1, -35)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger(1, -35), finger(2, 35)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [finger(1, -70), finger(2, 70)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  const initialWidth = (await image.boundingBox())!.width;
  await pinch();
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(initialWidth * 1.9);
  const zoomedWidth = (await image.boundingBox())!.width;
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/comments") writes.push(req.method());
  });
  for (const mode of ["Draw", "Pin"]) {
    await dialog.getByRole("button", { name: mode, exact: true }).click();
    await pinch();
    await expect(dialog.getByRole("button", { name: mode, exact: true })).toHaveAttribute("aria-pressed", "true");
    expect((await image.boundingBox())!.width).toBeCloseTo(zoomedWidth, 0);
    await expect(stage.locator(".image-review-ink > *")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Comment thread" })).toBeHidden();
  }
  expect(writes).toEqual([]);
});
