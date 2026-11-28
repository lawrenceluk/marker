import { test, expect, type Page } from "@playwright/test";

type Point = { x: number; y: number };

async function wordPoint(page: Page, word: string, lastGlyph = false): Promise<Point> {
  return page.locator(".prose p").first().evaluate((block, { word, lastGlyph }) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const offset = node.textContent!.indexOf(word);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, lastGlyph ? offset + word.length - 1 : offset);
      range.setEnd(node, offset + word.length);
      const rect = range.getClientRects()[0];
      return { x: rect.left + rect.width * (lastGlyph ? 0.85 : 0.5), y: (rect.top + rect.bottom) / 2 };
    }
    throw new Error(`Missing fixture word: ${word}`);
  }, { word, lastGlyph });
}

async function gesture(page: Page, point: Point, finish: "hold" | "tap" | "move" | "cancel" | "pinch" | "scroll", selector: string) {
  return page.locator(selector).first().evaluate(async (element, { point, finish }) => {
    const target = document.elementFromPoint(point.x, point.y);
    if (!target || !element.contains(target)) throw new Error("Gesture is outside its fixture target");

    function contact(identifier: number, clientX: number, clientY: number) {
      return { identifier, clientX, clientY };
    }
    function fire(type: string, touches: ReturnType<typeof contact>[], changedTouches: ReturnType<typeof contact>[]) {
      // Playwright's macOS WebKit has touch emulation but no public hold or Touch constructor.
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: changedTouches } });
      return !target!.dispatchEvent(event);
    }

    const finger = contact(1, point.x, point.y);
    const startPrevented = fire("touchstart", [finger], [finger]);
    const selectionPrevented = !target.dispatchEvent(new Event("selectstart", { bubbles: true, cancelable: true }));
    if (finish === "move") {
      const moved = contact(1, point.x, point.y + 40);
      fire("touchmove", [moved], [moved]);
      // Moving away and returning to the origin still cancels the hold.
      fire("touchmove", [finger], [finger]);
    }
    if (finish === "pinch") {
      const second = contact(2, point.x + 40, point.y);
      fire("touchstart", [finger, second], [second]);
      fire("touchend", [finger], [second]);
    }
    if (finish === "scroll") window.scrollBy({ top: 40, behavior: "instant" });
    if (finish !== "tap") await new Promise(resolve => setTimeout(resolve, 560));
    const beforeRelease = Boolean(document.querySelector(".comment-sheet[open]"));
    const endPrevented = fire(finish === "cancel" ? "touchcancel" : "touchend", [], [finger]);
    return { startPrevented, endPrevented, beforeRelease, selectionPrevented };
  }, { point, finish });
}

const content = "Review the **launch plan** before Friday. Open the [checklist](#checklist) for details.";
const composer = (page: Page) => page.getByRole("textbox", { name: "Comment as You" });

test("touch and release opens the normal composer, then persists a word or block comment", async ({ page, request }, info) => {
  const key = `comment-hold-${info.project.name}`;
  const note = `${content}\n\n${"A longer fixture keeps the page scrollable.\n\n".repeat(28)}`;
  expect((await request.post("/api/content", { data: { key, content: note } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();

  const paragraph = page.locator(".prose p").first();
  const quote = "Friday";
  const word = await wordPoint(page, quote, true);
  expect(await gesture(page, word, "hold", ".prose p")).toEqual({
    startPrevented: false, endPrevented: true, beforeRelease: false, selectionPrevented: true,
  });
  await expect(composer(page)).toBeFocused();
  await expect(page.locator(".comment-quote")).toHaveText(quote);
  await page.getByRole("button", { name: "Close", exact: true }).tap();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(quote);
  // Dismissing the software keyboard can resize and then pan the viewport.
  await page.evaluate(() => {
    window.visualViewport?.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -600 }));
    window.scrollTo({ top: 10, behavior: "instant" });
    window.visualViewport?.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByRole("button", { name: "Comment on selection" })).toBeVisible();
  const restoredWord = await wordPoint(page, quote, true);
  expect((await gesture(page, restoredWord, "hold", ".prose p")).endPrevented).toBe(false);
  await expect(composer(page)).toBeHidden();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  expect((await gesture(page, restoredWord, "hold", ".prose p")).endPrevented).toBe(true);
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("Check the date");
  await page.keyboard.press("Enter");
  await expect(composer(page)).toHaveValue("Check the date\n");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(composer(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();

  // Press the blank right edge of the paragraph's last line.
  const bounds = (await paragraph.boundingBox())!;
  const whitespace = { x: bounds.x + bounds.width - 4, y: bounds.y + bounds.height - 12 };
  const block = await gesture(page, whitespace, "hold", ".prose p");
  expect(block.endPrevented).toBe(true);
  await expect(page.locator(".comment-quote")).toHaveText("Review the launch plan before Friday. Open the checklist for details.");
  await composer(page).fill("Review this paragraph");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(composer(page)).toBeHidden();

  const snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments).toHaveLength(2);
  expect(snapshot.comments).toEqual(expect.arrayContaining([
    expect.objectContaining({
      anchor: expect.objectContaining({ exact: quote, position: { start: content.indexOf(quote), end: content.indexOf(quote) + quote.length } }),
      messages: [expect.objectContaining({ text: "Check the date" })],
    }),
    expect.objectContaining({
      anchor: expect.objectContaining({ exact: content, position: { start: 0, end: content.length } }),
      messages: [expect.objectContaining({ text: "Review this paragraph" })],
    }),
  ]));

  await page.reload();
  await expect(page.getByRole("button", { name: "Comments (2 open)" })).toBeVisible();
  // The block highlight also covers the link, which still owns its tap.
  const link = page.getByRole("link", { name: "checklist" });
  await expect(link.locator("mark")).toBeVisible();
  const linked = page.waitForEvent("popup");
  await link.tap();
  const linkedPage = await linked;
  await expect.poll(() => new URL(linkedPage.url()).hash).toBe("#checklist");
  await linkedPage.close();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name: "Comments (2 open)" }).tap();
  await expect(page.getByRole("button", { name: /Friday.*Check the date/u })).toBeVisible();
  await expect(page.getByRole("button", { name: /launch plan.*Review this paragraph/u })).toBeVisible();
});

test("short, cancelled and scrolling touches, links, controls, and drawing keep their own gestures", async ({ page, request }, info) => {
  const key = `comment-hold-cancel-${info.project.name}`;
  const note = `${content}\n\n- [ ] Send the release notes\n\n${"A longer fixture keeps the page scrollable.\n\n".repeat(48)}`;
  expect((await request.post("/api/content", { data: { key, content: note } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  const word = await wordPoint(page, "Friday");
  for (const finish of ["tap", "move", "cancel", "pinch", "scroll"] as const) {
    expect(await gesture(page, word, finish, ".prose p")).toEqual({
      startPrevented: false, endPrevented: false, beforeRelease: false, selectionPrevented: true,
    });
    await expect(composer(page)).toBeHidden();
    await expect(page.locator(".comment-hold")).toHaveCount(0);
  }
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => window.scrollTo(0, 0));

  // A link hold is left to the browser, and an ordinary tap still follows it.
  const link = page.getByRole("link", { name: "checklist" });
  const linkBox = (await link.boundingBox())!;
  const linkPoint = { x: linkBox.x + linkBox.width / 2, y: linkBox.y + linkBox.height / 2 };
  expect((await gesture(page, linkPoint, "hold", ".prose a")).endPrevented).toBe(false);
  const popup = page.waitForEvent("popup");
  await link.tap();
  const linkedPage = await popup;
  await expect.poll(() => new URL(linkedPage.url()).hash).toBe("#checklist");
  await linkedPage.close();

  const task = page.getByRole("checkbox", { name: "Send the release notes" });
  const taskBox = (await task.boundingBox())!;
  expect((await gesture(page, { x: taskBox.x + taskBox.width / 2, y: taskBox.y + taskBox.height / 2 }, "hold", ".reaction-task")).endPrevented).toBe(false);
  await task.tap();
  await expect(task).toBeChecked();

  await page.getByRole("navigation", { name: "Note actions" }).getByRole("button", { name: "More", exact: true }).tap();
  await page.getByRole("button", { name: "Draw on note" }).tap();
  await expect(page.getByRole("toolbar", { name: "Ink" })).toBeVisible();
  await page.getByRole("switch", { name: "Finger draws" }).tap();
  await expect(page.locator(".tap-select")).toHaveCSS("touch-action", "manipulation");
  expect((await gesture(page, await wordPoint(page, "Friday"), "hold", ".prose p")).endPrevented).toBe(false);
  await expect(composer(page)).toBeHidden();
});

test("a hold never opens a composer for an oversized inexact anchor", async ({ page, request }, info) => {
  const key = `comment-hold-anchor-limit-${info.project.name}`;
  const content = `Review the &amp; entity before the rest of the paragraph. ${"a longer paragraph ".repeat(440)}`;
  expect((await request.post("/api/content", { data: { key, content } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  await expect(page.locator('.prose p [data-source-exact="false"]')).toHaveCount(1);
  const result = await gesture(page, await wordPoint(page, "Review"), "hold", ".prose p");
  expect(result.endPrevented).toBe(false);
  expect(result.selectionPrevented).toBe(false);
  await expect(composer(page)).toBeHidden();
});

test("a rendered word split across Markdown formatting saves as one source quote", async ({ page, request }, info) => {
  const key = `comment-hold-inline-${info.project.name}`;
  const exact = "co**oper**ate";
  const content = `Please ${exact} on the review today.`;
  expect((await request.post("/api/content", { data: { key, content } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  expect((await gesture(page, await wordPoint(page, "oper"), "hold", ".prose p")).endPrevented).toBe(true);
  await expect(page.locator(".comment-quote")).toHaveText("cooperate");
  await composer(page).fill("Coordinate the review");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();
  const snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments[0].anchor.exact).toBe(exact);
});

test("inline controls divide adjacent words and unmappable word boundaries fall back to the full block", async ({ page, request }, info) => {
  const key = `comment-hold-boundary-${info.project.name}`;
  const paragraph = "Review &amp; **launch** before![diagram](asset:invalid)after then[^ref]later today.";
  const content = `${paragraph}\n\n[^ref]: Footnote text.`;
  expect((await request.post("/api/content", { data: { key, content } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();

  expect((await gesture(page, await wordPoint(page, "before"), "hold", ".prose p")).endPrevented).toBe(true);
  await expect(page.locator(".comment-quote")).toHaveText("before");
  await composer(page).fill("Before the image");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();

  expect((await gesture(page, await wordPoint(page, "later"), "hold", ".prose p")).endPrevented).toBe(true);
  await expect(page.locator(".comment-quote")).toHaveText("later");
  await composer(page).fill("After the footnote");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Comments (2 open)" })).toBeVisible();

  expect((await gesture(page, await wordPoint(page, "Review"), "hold", ".prose p")).endPrevented).toBe(true);
  await composer(page).fill("Review the block");
  await page.getByRole("button", { name: "Send comment", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Comments (3 open)" })).toBeVisible();

  const snapshot = await (await request.get(`/api/comments?key=${key}`)).json();
  expect(snapshot.comments.map((comment: { anchor: { exact: string } }) => comment.anchor.exact))
    .toEqual(expect.arrayContaining(["before", "later", paragraph]));
});

test("dismissing a composer leaves its quote selected while letting the user scroll away", async ({ page, request }, info) => {
  const key = `comment-hold-scroll-away-${info.project.name}`;
  const filler = "A paragraph keeps the note long enough to scroll.\n\n".repeat(28);
  expect((await request.post("/api/content", { data: { key, content: `${filler}Unique milestone.\n\n${filler}` } })).ok()).toBe(true);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();

  const paragraph = page.getByText("Unique milestone.", { exact: true });
  const point = await paragraph.evaluate(async element => {
    await document.fonts.ready;
    element.scrollIntoView({ block: "center", behavior: "instant" });
    // Let the browser deliver the scroll and viewport events before touching the note again.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const rect = element.getBoundingClientRect();
    return { x: rect.left + 15, y: rect.top + 12 };
  });
  expect((await gesture(page, point, "hold", ".prose")).endPrevented).toBe(true);
  await expect(composer(page)).toBeFocused();
  await page.getByRole("button", { name: "Close", exact: true }).tap();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Unique");
  await expect(page.getByRole("button", { name: "Comment on selection" })).toBeVisible();

  await page.evaluate(() => {
    window.visualViewport?.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -600 }));
    window.scrollTo({ top: 0, behavior: "instant" });
    window.dispatchEvent(new WheelEvent("wheel", { deltaX: 20 }));
  });
  // Check after the selection delay, which previously scrolled the selection into view again.
  await page.waitForTimeout(425);
  await expect(page.getByRole("button", { name: "Comment on selection" })).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("Unique");
});

test("the reader and block commenting still work on a browser without Segmenter", async ({ page, request }, info) => {
  const key = `comment-hold-no-segmenter-${info.project.name}`;
  const content = "Review the release plan.";
  expect((await request.post("/api/content", { data: { key, content } })).ok()).toBe(true);
  await page.addInitScript(() => Reflect.deleteProperty(Intl, "Segmenter"));
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)" })).toBeVisible();
  expect((await gesture(page, await wordPoint(page, "release"), "hold", ".prose p")).endPrevented).toBe(true);
  await expect(page.locator(".comment-quote")).toHaveText(content);
});
