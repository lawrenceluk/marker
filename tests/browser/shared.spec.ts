import { expect, test } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 } });

test("a shared note opens on a phone without authentication or private actions", async ({ page }) => {
  const privateCalls: string[] = [];
  const pageErrors: Error[] = [];
  page.on("pageerror", error => pageErrors.push(error));
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/(owner|creator|comments|meta|drafts|tap-select|emoji-suggest|transcribe)/.test(path)) privateCalls.push(path);
  });
  await page.goto("/?key=commenting-demo-v1&persist=1");
  await expect(page.getByRole("heading", { name: "A plan we can work on together" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Edit|Comments|Delete)\b/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copy link" })).toBeEnabled();
  await expect(page.getByRole("dialog", { name: "Share options" })).toContainText("Anyone with the link can read");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copy text" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Duplicate note|Change key|Edit tags|Delete/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "A plan we can work on together" })).toBeVisible();
  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(privateCalls).toEqual([]);
});

test("a link reader can see a question without answering for the owner", async ({ page }) => {
  await page.goto("/?key=reaction-demo-v1");
  await expect(page).toHaveURL(/\/n\/[A-Za-z0-9_-]+$/);
  await expect(page.getByRole("checkbox", { name: "Clear the desk before Monday" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "A shorter summary" })).toBeDisabled();
});
