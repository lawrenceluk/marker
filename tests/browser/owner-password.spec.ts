import { expect, test } from "@playwright/test";
import { browserTestPassword } from "../helpers/access";

test.describe("owner backup password UI", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("forms cannot leak secrets into URLs before hydration or with JavaScript disabled", async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
      javaScriptEnabled: false,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    const requestedUrls: string[] = [];
    page.on("request", (req) => requestedUrls.push(req.url()));
    try {
      await page.goto("/owner");
      const forms = page.locator("form");
      expect(await forms.count()).toBeGreaterThanOrEqual(2);
      for (const form of await forms.all()) {
        await expect(form).toHaveAttribute("method", "post");
      }
      await expect(page.getByLabel("Backup password", { exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Sign in with password" })).toBeDisabled();
      await expect(page.getByLabel("One-time setup code")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Create passkey" })).toBeDisabled();
      for (const url of requestedUrls) {
        expect(url).not.toContain("password=");
        expect(url).not.toContain("code=");
      }
    } finally {
      await context.close();
    }
  });

  test("owner page supports password-manager fields, wrong-password rejection, sign-in, and sign-out", async ({ page }) => {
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

    // Valid backup password signs in and issues a real owner session
    await page.getByLabel("Backup password", { exact: true }).fill(browserTestPassword);
    await page.getByRole("button", { name: "Sign in with password" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    // Signed-in /owner shows backup password management form with POST + password-manager hints
    await page.goto("/owner");
    await expect(page.getByRole("heading", { name: "Signed in" })).toBeVisible();
    await expect(page.locator("form")).toHaveAttribute("method", "post");
    await expect(page.locator('input[name="username"][autocomplete="username"]')).toHaveAttribute("value", "owner");
    await expect(page.locator('input[autocomplete="current-password"]')).toBeVisible();
    await expect(page.locator('input[autocomplete="new-password"]')).toBeVisible();

    // Clean up this browser's session
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();
  });
});
