import { expect, test } from "@playwright/test";
import { OWNER_COOKIE } from "../../app/lib/ownerKeys";
import { passwordBrowserSessions } from "../helpers/access";

test.use({ storageState: { cookies: [], origins: [] } });

test("owner page supports backup password set while signed in, password-manager fields, sign-out, and sign-in", async ({ context, page }, testInfo) => {
  const session = passwordBrowserSessions[testInfo.project.name as keyof typeof passwordBrowserSessions]
    ?? passwordBrowserSessions.chromium;
  const pw = `browser-backup-${testInfo.project.name}-12345`;

  // Signed-out /owner shows passkey + password sign-in with password-manager attributes
  await page.goto("/owner");
  await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible();
  await expect(page.locator('input[name="username"][autocomplete="username"]')).toHaveAttribute("value", "owner");
  await expect(page.locator('input[autocomplete="current-password"]')).toBeVisible();

  // Wrong password is rejected and stays signed out
  await page.getByLabel("Backup password", { exact: true }).fill("wrong-password-12345");
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/owner$/);

  // Sign in with an isolated disposable owner session so other tests' shared ownerValue is untouched
  await context.addCookies([{
    name: OWNER_COOKIE, value: session, domain: "127.0.0.1", path: "/",
    secure: true, httpOnly: true, expires: -1, sameSite: "Lax",
  }]);

  await page.goto("/owner");
  await expect(page.getByRole("heading", { name: "Signed in" })).toBeVisible();
  await expect(page.locator('input[name="username"][autocomplete="username"]')).toHaveAttribute("value", "owner");
  await expect(page.locator('input[autocomplete="new-password"]')).toBeVisible();

  await page.getByLabel("New backup password").fill(pw);
  await page.getByRole("button", { name: /backup password/i }).click();
  await expect(page.getByRole("status")).toContainText("Backup password saved.");

  // Sign out and sign back in with the backup password
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();

  await page.getByLabel("Backup password", { exact: true }).fill(pw);
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  // Clean up the session created by password login
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});
