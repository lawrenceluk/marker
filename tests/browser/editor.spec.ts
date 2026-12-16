import { expect, test } from "@playwright/test";
import { apiPath } from "../helpers/api-url";

test("save conflicts stay visible, apply to one revision and clear on cancel", async ({ page, request }, info) => {
  const key = `editor-conflict-${info.project.name}-${Date.now()}`;
  const write = (content: string) => request.post("/api/content", { data: { key, content } });
  await write("Original");
  await page.goto(`/?key=${key}&persist=1`);
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const draft = page.getByLabel("Note content");
  const warning = page.getByRole("alert").filter({ hasText: "Saving again will overwrite" });
  async function expectConflict() {
    const response = page.waitForResponse(r => apiPath(r.url(), "/api/content") && r.request().method() === "POST");
    await save.click();
    expect((await response).status()).toBe(409);
    await expect(warning).toBeInViewport();
    // A banner behind the fixed editor still counts as visible to Playwright.
    expect(await warning.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await expect(draft).toHaveValue("My draft");
  }

  await edit.click();
  await draft.fill("My draft");
  await write("Remote edit");
  await page.keyboard.down("Control");
  await page.keyboard.down("s");
  await expect(warning).toBeInViewport();
  // OS key repeat after the 409 must not count as confirmation.
  await page.keyboard.down("s");
  await page.keyboard.up("s");
  await page.keyboard.up("Control");
  await expect(warning).toBeInViewport();
  await page.keyboard.down("Escape");
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(draft).toHaveValue("My draft");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(warning).toHaveCount(0);

  await edit.click();
  await draft.fill("My draft");
  await expectConflict();
  await write("Another remote edit");
  await expectConflict();
  await save.click();
  await expect(page.locator(".prose")).toHaveText("My draft");
});
