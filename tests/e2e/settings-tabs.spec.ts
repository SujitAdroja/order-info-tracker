import { expect, test } from "@playwright/test";
import { signUp } from "./helpers";

// Settings is split into four tabs, kept in the URL (?tab=).
test("tabs: click, deep link, back/forward and arrow keys", async ({
  page,
}) => {
  await signUp(page, "/settings");
  // Hydrated once the push card has checked this device.
  await expect(page.getByTestId("push-settings")).not.toHaveAttribute(
    "data-status",
    "checking",
  );

  const tab = (name: RegExp) => page.getByRole("tab", { name });
  const general = tab(/^General/);
  const email = tab(/^Email/);
  const account = tab(/^Account/);

  // General by default.
  await expect(general).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel")).toHaveCount(1);
  await expect(page.getByRole("tabpanel")).toContainText("Appearance");

  // Clicking updates the URL and the panel.
  await email.click();
  await expect(page).toHaveURL(/\/settings\?tab=email$/);
  await expect(email).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("forwarding-address")).toBeVisible();
  await expect(page.getByTestId("theme-switch").last()).toBeHidden();

  // Log out sits by the title, so it's there on every tab.
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await account.click();
  await expect(page).toHaveURL(/\?tab=account$/);
  await expect(page.getByTestId("account-email")).toBeVisible();

  // Back and forward move between tabs.
  await page.goBack();
  await expect(email).toHaveAttribute("aria-selected", "true");
  await page.goForward();
  await expect(account).toHaveAttribute("aria-selected", "true");

  // Arrow keys move the selection and focus (and wrap around).
  await account.focus();
  await page.keyboard.press("ArrowRight");
  await expect(general).toHaveAttribute("aria-selected", "true");
  await expect(general).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(account).toHaveAttribute("aria-selected", "true");

  // Deep link straight to a tab; unknown values fall back to General.
  await page.goto("/settings?tab=notifications");
  await expect(tab(/^Notifications/)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Send reminders at")).toBeVisible();
  await page.goto("/settings?tab=nope");
  await expect(general).toHaveAttribute("aria-selected", "true");
});
