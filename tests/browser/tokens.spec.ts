import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

/** Contrast floors for the palette, read live from the page. Exact values are graded against Figma in figma-eval.spec.ts. */
const channels = (color: string) => {
  const n = color.match(/[\d.]+/g)!.map(Number);
  return color.startsWith("color(") ? n.slice(0, 3).map(c => c * 255) : n.slice(0, 3);
};
const relative = (color: string) => {
  const [r, g, b] = channels(color).map(c => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [relative(a), relative(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const PAIRS: [string, string][] = [
  ["--foreground", "--background"],
  ["--muted", "--background"],
  ["--accent-new", "--background"],
  ["--danger", "--background"],
  ["--foreground", "--surface"],
  ["--muted", "--surface"],
  ["--accent-new", "--surface"],
  ["--danger", "--surface"],
  ["--foreground", "--anchor-highlight"],
  ["--on-slab", "--slab"],
  ["--on-slab-muted", "--slab"],
  ["--background", "--accent-new"],
];
const names = [...new Set([...PAIRS.flat(), "--anchor-rule"])];
// Fail fast if a pair names a token the design system no longer has.
const known = new Set(Object.values(JSON.parse(readFileSync("tests/fixtures/figma-tokens.json", "utf8")).color).map(c => (c as { css: string }).css));

for (const colorScheme of ["light", "dark"] as const) {
  test(`palette text pairs hold WCAG AA in ${colorScheme}`, async ({ page }) => {
    for (const name of names) expect(known.has(name), `${name} is in the Figma export`).toBe(true);
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Marker", exact: true })).toBeVisible();
    const resolved = await page.evaluate(tokens => {
      const probe = document.body.appendChild(document.createElement("span"));
      const out: Record<string, string> = {};
      for (const name of tokens) {
        probe.style.color = `var(${name})`;
        out[name] = getComputedStyle(probe).color;
      }
      probe.remove();
      return out;
    }, names);
    for (const [fg, bg] of PAIRS) expect(contrast(resolved[fg], resolved[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(resolved["--anchor-rule"], resolved["--anchor-highlight"]), "comment underline on its highlight").toBeGreaterThanOrEqual(3);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(resolved["--background"]);
    // The full-height wrapper paints over body in the app. It must stay on the page token.
    const canvas = page.locator(".bg-background").first();
    await expect(canvas).toHaveCSS("background-color", resolved["--background"]);
    await expect(page.locator("html")).toHaveAttribute("data-paper", "linen");
    await page.evaluate(() => { document.documentElement.dataset.paper = "cream"; });
    const original = colorScheme === "light"
      ? { page: "rgb(243, 238, 228)", ink: "rgb(42, 37, 32)" }
      : { page: "rgb(30, 27, 24)", ink: "rgb(237, 230, 218)" };
    await expect(canvas).toHaveCSS("background-color", original.page);
    await expect(canvas).toHaveCSS("color", original.ink);
  });
}

test("the reader, comments, menus, toasts and editor follow a single surface token", async ({ page, request }, info) => {
  const key = `paper-${crypto.randomUUID()}`;
  const content = "Sunday market\n\nMeet at the gate. Bring `bread`.";
  const note = await request.post("/api/content", { data: { key, content } });
  const start = content.indexOf("gate");
  await expect(await request.post("/api/comments", { data: {
    key, if_rev: (await note.json()).rev,
    operations: [{ action: "create", start, end: start + 4, text: "At nine?" }],
  } })).toBeOK();
  // Override just the surface so a matching hex constant or a page-colored panel can't pass.
  const fill = "rgb(227, 231, 237)";
  await page.addInitScript(color => {
    document.addEventListener("DOMContentLoaded", () => document.documentElement.style.setProperty("--surface", color));
  }, fill);
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.locator(".note-toolbar")).toHaveCSS("background-color", fill);
  await expect(page.locator(".prose code")).toHaveCSS("background-color", fill);
  const mark = page.locator("[data-comments]");
  await expect(mark).toBeVisible();
  await expect(mark).not.toHaveCSS("background-color", fill);
  if (info.project.name === "chromium") {
    await expect(page.locator(".rail-card")).toHaveCSS("background-color", fill);
    await page.locator(".rail-card").click();
  } else {
    await mark.click();
  }
  const thread = page.getByRole("dialog", { name: "Comment thread" });
  await expect(thread).toHaveCSS("background-color", fill);
  await expect(thread.getByRole("textbox")).toHaveCSS("background-color", fill);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("group", { name: "Editor actions" })).toHaveCSS("background-color", fill);
  await expect(page.getByLabel("Note content")).not.toHaveCSS("background-color", fill);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "More options" })).toHaveCSS("background-color", fill);
  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  const toast = page.locator(".note-toast");
  await expect(toast).toContainText("Viewing duplicate");
  await expect(toast).toHaveCSS("background-color", fill);
});
