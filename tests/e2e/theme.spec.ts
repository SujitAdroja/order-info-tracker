import { expect, test, type Page } from "@playwright/test";
import { signUp } from "./helpers";

// Light / Dark / System: in the top bar on desktop, in Settings on phones.
test.use({ timezoneId: "Asia/Kolkata" });

const html = (page: Page) => page.locator("html");

test("System follows the device, and a saved choice wins over it", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await signUp(page);
  await page.goto("/settings");
  // Nothing chosen yet: System, so the device's dark setting applies.
  const appearance = page
    .getByTestId("theme-switch")
    .filter({ visible: true })
    .last();
  await expect(
    appearance.getByRole("radio", { name: "System" }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(html(page)).toHaveClass(/\bdark\b/);

  // Choose Light: kept after a reload, even though the device is dark.
  await appearance.getByRole("radio", { name: "Light" }).click();
  await expect(html(page)).not.toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(html(page)).not.toHaveClass(/\bdark\b/);
  await expect(
    page
      .getByTestId("theme-switch")
      .filter({ visible: true })
      .last()
      .getByRole("radio", { name: "Light" }),
  ).toHaveAttribute("aria-checked", "true");

  // Back to System: follows the device again.
  await page
    .getByTestId("theme-switch")
    .filter({ visible: true })
    .last()
    .getByRole("radio", { name: "System" })
    .click();
  await expect(html(page)).toHaveClass(/\bdark\b/);
});

test("the top bar switch on desktop; Settings on phones", async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await signUp(page);
  await page.goto("/dashboard");
  const header = page.locator("header").getByTestId("theme-switch");

  if (isMobile) {
    // Phones keep the top bar clean: the choice lives in Settings.
    await expect(header).toBeHidden();
    await page.goto("/settings");
    await page
      .getByRole("main")
      .getByTestId("theme-switch")
      .getByRole("radio", { name: "Dark" })
      .click();
  } else {
    await expect(header).toBeVisible();
    await header.getByRole("radio", { name: "Dark" }).click();
  }
  await expect(html(page)).toHaveClass(/\bdark\b/);

  // The choice holds on every page of the app.
  for (const path of ["/dashboard", "/add", "/settings"]) {
    await page.goto(path);
    await expect(html(page)).toHaveClass(/\bdark\b/);
  }
});
