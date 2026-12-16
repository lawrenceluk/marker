import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { apiPath, checkRevision, pauseNextRequest } from "../helpers/api-url";

const content = `First point and second point. Select these words to add a comment.

Third point with a **formatted** phrase.

| Name | Very wide code |
| --- | --- |
| First row | ${"abcdefgh".repeat(24)} |

\`\`\`
${"abcdefgh".repeat(32)}
\`\`\``;

async function openNote(page: Page, request: APIRequestContext) {
  const key = `rail-${crypto.randomUUID()}`;
  const note = await request.post("/api/content", { data: { key, content } });
  const operations = ["First point", "second point", "Third point with a **formatted** phrase"].map((quote, index) => ({
    action: "create", start: content.indexOf(quote), end: content.indexOf(quote) + quote.length,
    text: index ? `Comment ${index + 1}` : "A longer question. ".repeat(25).trim(),
  }));
  // Enter the comments from bottom to top, including two on the same line.
  const response = await request.post("/api/comments", { data: { key, if_rev: (await note.json()).rev, operations: operations.reverse() } });
  await expect(response).toBeOK();
  const { rev, comments } = await response.json();
  const replies = ["First reply", "Second reply"].map(text => ({ action: "reply", id: comments.at(-1).id, text }));
  await expect(await request.post("/api/comments", { data: { key, if_rev: rev, operations: replies } })).toBeOK();
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.locator("mark").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  expect(bounds).not.toBeNull();
  return bounds!;
}

async function expectSeparated(page: Page, extra: string) {
  await expect.poll(() => page.locator(`.rail-card:visible, ${extra}`).evaluateAll(elements => {
    const rects = elements.map(el => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    return rects.slice(1).every((r, i) => r.top >= rects[i].bottom + 15.5);
  })).toBe(true);
}

test("the reader, editor, Home and folder share one measure across the rail breakpoint", async ({ page, request }, info) => {
  const mobile = info.project.name === "iphone-webkit";
  await openNote(page, request);
  const widths = mobile ? [320, 430] : [768, 1024, 1119, 1120, 1280, 1920, 1440];
  for (const width of widths) {
    await page.setViewportSize({ width, height: mobile ? 932 : 900 });
    const prose = await box(page.locator(".prose"));
    expect(prose.width).toBe(Math.min(width - 32, 600));
    expect(prose.x).toBeCloseTo(width < 1120 ? (width - prose.width) / 2 : Math.min(96, width / 15), 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const rail = page.locator(".comment-rail");
    if (width < 1120) await expect(rail).toBeHidden();
    else {
      await expect(rail).toBeVisible();
      const bounds = await box(rail);
      expect(bounds.width).toBe(320);
      expect(bounds.x - prose.x - prose.width).toBeCloseTo(72, 0);
    }
  }
  const { x, width } = await box(page.locator(".prose"));
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const textarea = page.getByLabel("Note content");
  await expect(textarea).toBeFocused();
  expect(await box(textarea)).toMatchObject({ x, width });
  // The toolbar fill extends past the column so all four actions still fit at 430px.
  const toolbar = page.getByRole("group", { name: "Editor actions" });
  const insert = await box(toolbar.getByRole("button", { name: "Insert image" }));
  const save = await box(toolbar.getByRole("button", { name: "Save", exact: true }));
  expect(insert.y).toBeCloseTo(save.y, 0);
  expect(insert.x).toBeCloseTo(x, 0);
  expect(save.x + save.width).toBeCloseTo(x + width, 0);
  await page.goto("/");
  expect(await box(page.getByLabel("Secret key"))).toMatchObject({ x, width });
  await page.goto("/c");
  expect(await box(page.locator("main"))).toMatchObject({ x, width });
});

test("a pushed preview opens in place and a growing thread clears the neighboring cards", async ({ page, request }, info) => {
  test.skip(info.project.name !== "chromium", "Wide reader");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1120, height: 900 });
  await openNote(page, request);
  const cards = page.locator(".rail-card");
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toContainText("1 more");
  await expect(cards.first()).not.toContainText("Second reply");
  expect((await box(cards.first().locator(".comment-text").first())).height).toBe(80);
  const first = await box(cards.first()), second = await box(cards.nth(1));
  expect(first.y).toBeCloseTo((await box(page.locator("mark").first())).y, 0);
  expect(second.y).toBeCloseTo(first.y + first.height + 16, 0);
  await cards.first().focus();
  await page.keyboard.press("Tab");
  await expect(cards.filter({ hasText: "Comment 2" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cards.filter({ hasText: "Comment 3" })).toBeFocused();
  const sheet = page.getByRole("dialog", { name: "Comment thread" });
  await cards.nth(1).press("Enter");
  await expect(sheet).toContainText("Comment 2");
  await expect.poll(async () => (await box(sheet)).y).toBeCloseTo(second.y, 0);
  expect((await box(sheet)).x).toBeGreaterThan((await box(page.locator(".prose"))).x + 600);
  await page.getByLabel("Reply as You").fill("A sufficiently long reply. ".repeat(24));
  await sheet.getByRole("button", { name: "Send reply" }).click();
  await expect(sheet).toContainText("A sufficiently long reply.");
  await expectSeparated(page, ".comment-sheet[open]");
  await page.keyboard.press("Escape");
  await expect(cards.nth(1)).toBeFocused();
  await page.locator("mark").first().click();
  await expect(sheet).toContainText("Second reply");
  await page.setViewportSize({ width: 1119, height: 800 });
  await expect(page.locator(".comment-rail")).toBeHidden();
  await expect(sheet).toHaveCSS("width", "328px");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectSeparated(page, ".comment-sheet[open]");
  await sheet.getByRole("button", { name: "Resolve thread" }).click();
  await expect(cards).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await box(cards.first())).y).toBeCloseTo(first.y, 0);
});

test("a wide landscape touchscreen keeps the thread actions inside the rail", async ({ page, request }, info) => {
  test.skip(info.project.name !== "iphone-webkit", "Coarse pointer");
  await page.setViewportSize({ width: 1180, height: 520 });
  await openNote(page, request);
  await page.locator(".rail-card").first().tap();
  const sheet = page.getByRole("dialog", { name: "Comment thread" });
  await expect(sheet).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByRole("button", { name: "Resolve thread" })).toBeInViewport({ ratio: 1 });
  expect((await box(sheet)).x).toBeGreaterThan((await box(page.locator(".prose"))).x + 600);
  await sheet.getByRole("button", { name: "Close" }).tap();
  await expect(sheet).toBeHidden();
});

test("an open reply stays in view when a wide reader becomes a short popover", async ({ page, request }, info) => {
  test.skip(info.project.name !== "chromium", "Desktop popover");
  await page.setViewportSize({ width: 1300, height: 900 });
  await openNote(page, request);
  await page.locator(".rail-card").last().click();
  const sheet = page.getByRole("dialog", { name: "Comment thread" });
  await sheet.getByLabel("Reply as You").fill("Keep this draft");
  await page.setViewportSize({ width: 960, height: 330 });
  await expect(sheet).toBeInViewport({ ratio: 1 });
  await expect(sheet.getByLabel("Reply as You")).toHaveValue("Keep this draft");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
});

test("a dense rail scrolls to the last card and holds its place behind a modal thread", async ({ page, request }, info) => {
  test.skip(info.project.name !== "chromium", "Wide reader");
  await page.setViewportSize({ width: 1120, height: 670 });
  const key = `dense-${crypto.randomUUID()}`;
  const content = "One short sentence.";
  const note = await request.post("/api/content", { data: { key, content } });
  const operations = Array.from({ length: 10 }, (_, index) => ({
    action: "create", start: 0, end: 3, text: `Question ${index + 1}. ${"Text wrapping over four lines. ".repeat(6)}`,
  }));
  const created = await request.post("/api/comments", { data: { key, if_rev: (await note.json()).rev, operations } });
  await expect(created).toBeOK();
  await page.goto(`/?key=${key}&persist=1`);
  const cards = page.locator(".rail-card:visible");
  await expect(cards).toHaveCount(10);
  await expectSeparated(page, ".comment-sheet[open]");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".scroll-actions")).toHaveAttribute("inert", "");
  const position = () => page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight]);
  const rest = await position();
  expect(rest[0]).toBeGreaterThan(0);
  await cards.last().click();
  await expect(page.getByRole("dialog", { name: "Comment thread" })).toBeVisible();
  await expectSeparated(page, ".comment-sheet[open]");
  const open = await position();
  await page.mouse.move(100, 400);
  await page.mouse.wheel(0, -800);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await position()).toEqual(open);
  await page.keyboard.press("Escape");
  await expect.poll(position).toEqual(rest);
  await expect(cards.last()).toBeFocused();

  const { rev, comments } = await created.json();
  await expect(await request.post("/api/comments", { data: {
    key, if_rev: rev, operations: [{ action: "reply", id: comments.at(-1).id, text: "Remote reply" }],
  } })).toBeOK();
  await checkRevision(page);
  const refresh = page.getByRole("button", { name: "Note updated · Refresh" });
  await expect(refresh).toBeVisible();
  // The sticky prompt contributes 40px to the document until it disappears.
  // Compare the rail's screen position, not the raw document scroll offset.
  const rail = page.locator(".comment-rail");
  const before = await box(rail);
  const lastTop = (await box(cards.last())).y;
  const release = await pauseNextRequest(page, "/api/comments");
  await refresh.click();
  try {
    await expect(cards).toHaveCount(0); // Never expose stale threads on new text.
    await expect(rail).toHaveAttribute("aria-busy", "true");
    expect(await box(rail)).toEqual(before);
  } finally {
    release();
  }
  await expect(cards.last()).toContainText("Remote reply");
  await expect(rail).toHaveAttribute("aria-busy", "false");
  expect((await box(cards.last())).y).toBe(lastTop);

  await request.post("/api/content", { data: { key, content: "A replacement." } });
  await checkRevision(page);
  await page.route(url => apiPath(url.href, "/api/comments"), route =>
    route.fulfill({ status: 503, json: { error: "Comments temporarily unavailable" } }), { times: 1 });
  await refresh.click();
  await expect(page.getByRole("alert").filter({ hasText: "Comments temporarily unavailable" })).toBeVisible();
  await expect(rail).toHaveAttribute("aria-busy", "false");
  await expect(rail).toHaveCSS("height", "0px");
});

test("a new comment can be drafted during refresh without cancelling the incoming threads", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  const key = `refresh-${crypto.randomUUID()}`;
  const note = await request.post("/api/content", { data: { key, content: "Original passage." } });
  const operations = Array.from({ length: 12 }, (_, i) => ({
    action: "create", start: 0, end: 8, text: `Question ${i + 1}`,
  }));
  await expect(await request.post("/api/comments", { data: { key, if_rev: (await note.json()).rev, operations } })).toBeOK();
  await page.goto(`/?key=${key}&persist=1`);
  const rail = page.locator(".comment-rail");
  const cards = rail.locator(".rail-card");
  await expect(cards).toHaveCount(12);
  await expect.poll(async () => (await box(rail)).height).toBeGreaterThan(640);
  const replacement = await request.post("/api/content", { data: { key, content: "A completely new paragraph." } });
  await expect(replacement).toBeOK();
  const { rev } = await replacement.json();
  await checkRevision(page);
  const release = await pauseNextRequest(page, "/api/comments");
  const writes: number[] = [];
  page.on("request", req => {
    if (apiPath(req.url(), "/api/comments") && req.method() === "POST") writes.push(req.postDataJSON().if_rev);
  });
  const field = page.getByLabel("Comment as You");
  const send = page.getByRole("button", { name: "Send comment" });
  const paragraph = page.locator(".prose p [data-source-start]");
  try {
    await page.getByRole("button", { name: "Note updated · Refresh" }).click();
    await expect(rail).toHaveAttribute("aria-busy", "true");
    await paragraph.selectText();
    await page.getByRole("button", { name: "React to selection" }).click();
    await expect(page.getByRole("button", { name: /^React with/ }).first()).toBeDisabled();
    await expect(page.getByRole("button", { name: "Search emoji" })).toBeDisabled();
    await page.mouse.click(10, 10);
    await paragraph.selectText();
    await page.getByRole("button", { name: "Comment on selection" }).click();
    await field.fill("Keep my draft");
    await field.press("Control+Enter");
    await expect(send).toBeDisabled();
    await expect(field).toHaveValue("Keep my draft");
  } finally {
    release();
  }
  await expect(rail).toHaveAttribute("aria-busy", "false");
  await expect(rail).toHaveCSS("height", "0px");
  await expect(send).toBeEnabled();
  await expect(field).toHaveValue("Keep my draft");
  expect(writes).toHaveLength(0);
  await send.click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Keep my draft");
  expect(writes).toEqual([rev]);
});

test("scroll arrows yield to a restored preview after a resize", async ({ page, request }, info) => {
  test.skip(info.project.name !== "chromium", "Wide reader");
  await page.setViewportSize({ width: 1280, height: 650 });
  const key = `arrows-${crypto.randomUUID()}`;
  const content = "Paragraph.\n\n".repeat(11) + "Target.\n\n" + "More text.\n\n".repeat(12);
  const note = await request.post("/api/content", { data: { key, content } });
  const start = content.indexOf("Target");
  await expect(await request.post("/api/comments", { data: {
    key, if_rev: (await note.json()).rev, operations: [{ action: "create", start, end: start + 6, text: "One comment" }],
  } })).toBeOK();
  await page.goto(`/?key=${key}&persist=1`);
  const card = page.locator(".rail-card");
  await card.click();
  await page.setViewportSize({ width: 1120, height: 650 });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(card).toBeVisible();
  const arrows = page.locator(".scroll-actions");
  const a = await box(arrows), b = await box(card);
  expect(a.x).toBeLessThan(b.x + b.width);
  expect(a.y + a.height).toBeGreaterThan(b.y);
  expect(a.y).toBeLessThan(b.y + b.height);
  await expect(arrows).toHaveAttribute("inert", "");
});

test("the widest selection, emoji picker and composer reserve space beside the quote", async ({ page, request }, info) => {
  test.skip(info.project.name !== "chromium", "Desktop double click");
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, request);
  const card = page.locator(".rail-card").first();
  const rest = await box(card);
  await page.locator(".prose span").filter({ hasText: "Select these words" }).dblclick();
  const group = page.locator(".selection-group");
  await expect(group.getByRole("button", { name: "Smaller selection" })).toBeVisible();
  expect((await box(group)).width).toBe(209);
  await expectSeparated(page, ".selection-group");
  await group.getByRole("button", { name: "React to selection" }).click();
  await group.getByRole("button", { name: "Search emoji" }).click();
  await expect(page.locator(".emoji-picker-panel")).toBeVisible();
  await expectSeparated(page, ".emoji-picker-panel");
  await page.mouse.click(10, 10);
  await expect.poll(async () => (await box(card)).y).toBeCloseTo(rest.y, 0);
  await page.locator(".prose span").filter({ hasText: "Select these words" }).dblclick();
  await group.getByRole("button", { name: "Comment on selection" }).click();
  await expect(page.getByLabel("Comment as You")).toBeFocused();
  await expectSeparated(page, ".comment-sheet[open]");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await box(card)).y).toBeCloseTo(rest.y, 0);
});
