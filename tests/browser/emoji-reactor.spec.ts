import { expect, test } from "@playwright/test";

test("selection separates compact emoji reactions from the written comment composer", async ({ page, request }, info) => {
  let key = `emoji-reactor-picker-${Date.now()}`;
  const content = "The tiny dinosaur won the design review. Everyone cheered.";
  await request.post("/api/content", { data: { key, content } });
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  const select = async (start: number, end: number) => {
    await page.locator(".prose [data-source-start]").filter({ hasText: content }).evaluate((element, offsets) => {
      window.getSelection()!.setBaseAndExtent(element.firstChild!, offsets.start, element.firstChild!, offsets.end);
      document.dispatchEvent(new Event("selectionchange"));
    }, { start, end });
    await expect(page.getByRole("button", { name: "Comment on selection" })).toBeVisible();
    await expect(page.getByRole("button", { name: "React to selection" })).toBeVisible();
  };
  await select(9, 17);
  await page.getByRole("button", { name: "React to selection" }).click();
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).toBeVisible();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "React to selection" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Comment on selection" })).toHaveCount(0);
  expect((await page.getByRole("button", { name: "Search emoji" }).boundingBox())!.width).toBe(48);
  await page.screenshot({ path: `test-results/emoji-reactor-inline-${test.info().project.name}.png` });
  await expect(page.getByRole("button", { name: /^React with / })).toHaveCount(3);
  await page.getByRole("button", { name: "Search emoji" }).click();
  await expect(page.getByRole("button", { name: "React to selection" })).toHaveCount(0);
  await page.evaluate(() => {
    window.visualViewport?.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByPlaceholder("Search")).toBeVisible();
  const viewport = page.viewportSize()!;
  const picker = page.locator(".emoji-picker-panel");
  const fullHeight = (await picker.boundingBox())!.height;
  const search = page.getByPlaceholder("Search");
  // The picker ships its own themes. Neither should paint over Marker's surface.
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    const fill = await picker.evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(picker.locator(".EmojiPickerReact")).toHaveCSS("background-color", fill);
    await expect(search).toHaveCSS("background-color", fill);
  }
  const match = page.getByRole("button", { name: /brachiosaurus|tyrannosaurus/i }).first();
  await search.fill("dinosaur");
  // The available height can change as the keyboard opens during a search.
  await page.setViewportSize({ width: viewport.width, height: info.project.name === "iphone-webkit" ? 410 : 300 });
  await expect.poll(async () => (await picker.boundingBox())!.height).toBeLessThan(fullHeight);
  await expect(search).toHaveValue("dinosaur");
  await expect(match).toBeVisible();
  await page.setViewportSize(viewport);
  await expect.poll(async () => (await picker.boundingBox())!.height).toBe(fullHeight);
  await match.click();
  await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  let snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments[0].messages[0].text).toMatch(/[🦕🦖]/u);
  expect(snapshot.comments[0].anchor.exact).toBe("dinosaur");

  key = `emoji-reactor-quick-${Date.now()}`;
  await request.post("/api/content", { data: { key, content } });
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  await select(50, 57);
  await page.getByRole("button", { name: "React to selection" }).click();
  await page.getByRole("button", { name: "React with 👍" }).click();
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).not.toBeVisible();
  snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments.some((comment: { messages: { text: string }[] }) => comment.messages[0].text === "👍")).toBe(true);
  expect(snapshot.comments[0].anchor.exact).toBe("cheered");

  key = `emoji-reactor-text-${Date.now()}`;
  await request.post("/api/content", { data: { key, content } });
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  await select(0, 8);
  await page.getByRole("button", { name: "React to selection" }).click();
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Comment on selection" })).toBeVisible();
  await page.getByRole("button", { name: "React to selection" }).click();
  // Tap outside (mid-screen: on phones the bottom edge is the bar itself).
  if (info.project.name === "iphone-webkit") await page.touchscreen.tap(20, page.viewportSize()!.height / 2);
  else await page.mouse.click(20, page.viewportSize()!.height / 2);
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).toHaveCount(0);
  await select(0, 8);
  await page.getByRole("button", { name: "Comment on selection" }).click();
  await expect(page.getByRole("toolbar", { name: "Emoji reactions" })).not.toBeVisible();
  await expect(page.getByLabel("Comment as You")).toBeFocused();
  await page.getByLabel("Comment as You").fill("A written note still works.");
  await page.getByRole("button", { name: "Send comment" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments.some((comment: { messages: { text: string }[] }) => comment.messages[0].text === "A written note still works.")).toBe(true);
});
