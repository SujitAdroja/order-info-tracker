import { expect, test } from "@playwright/test";
import { E2E_SECRETS } from "../../playwright.config";
import { signUp } from "./helpers";
import { gmailVerification } from "./inbound-fixtures";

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

// Setup (/onboarding): one tab per way of getting orders in.
test("setup tabs: Connect Gmail first, deep links, and the confirmation dot", async ({
  page,
  request,
}) => {
  await signUp(page, "/onboarding");
  const tab = (name: RegExp) => page.getByRole("tab", { name });

  // Connect Gmail leads; its button goes to Google's consent (full load).
  await expect(tab(/Gmail$/)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("setup-connect-gmail")).toHaveAttribute(
    "href",
    "/api/email-connections/gmail/connect",
  );
  // Reminders sit below the tabs, whichever is open.
  await expect(
    page.getByRole("heading", { name: "Get reminders on your phone" }),
  ).toBeVisible();

  await tab(/^Forward/).click();
  await expect(page).toHaveURL(/\/onboarding\?tab=forward$/);
  const to = (await page
    .getByTestId("forwarding-address")
    .textContent())!.trim();
  await expect(page.getByTestId("forwarding-address")).toBeVisible();

  await tab(/^By hand|^Add by hand/).click();
  await expect(
    page.getByRole("link", { name: "Add a purchase" }),
  ).toBeVisible();

  // Settings' "Set up or check Gmail forwarding" opens the Auto-forward tab.
  await page.goto("/settings?tab=email");
  // Hydrated once the push card has checked this device.
  await expect(page.getByTestId("push-settings")).not.toHaveAttribute(
    "data-status",
    "checking",
  );
  await page
    .getByRole("link", { name: "Set up or check Gmail forwarding" })
    .click();
  await expect(page).toHaveURL(/\/onboarding\?tab=auto-forward$/);
  const autoForward = tab(/^Auto-forward/);
  await expect(autoForward).toHaveAttribute("aria-selected", "true");
  await expect(autoForward.getByRole("img")).toHaveCount(0);

  // Gmail's confirmation arrives: a dot marks the tab until it's done.
  const auth = `Basic ${Buffer.from(
    `${E2E_SECRETS.INBOUND_WEBHOOK_USER}:${E2E_SECRETS.INBOUND_WEBHOOK_PASSWORD}`,
  ).toString("base64")}`;
  await request.post("/api/inbound/email", {
    data: gmailVerification(to, "123456789"),
    headers: { authorization: auth },
  });
  await expect(async () => {
    await page.reload();
    await expect(
      autoForward.getByRole("img", { name: "Gmail's confirmation is waiting" }),
    ).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 45_000 });
});

// Landing: Connect Gmail leads the "Get your orders in" tabs.
test("landing: setup tabs switch in place", async ({ page }) => {
  await page.goto("/");
  const tabs = page.getByRole("tablist", {
    name: "Ways to get your orders in",
  });
  await expect(
    tabs.getByRole("tab", { name: /Gmail$/ }).first(),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("What KeepTrack does with Gmail")).toBeVisible();

  await page.getByTestId("landing-setup-tab-filter").click();
  await expect(page.getByRole("button", { name: "Copy filter" })).toBeVisible();
  await expect(page.getByText("What KeepTrack does with Gmail")).toBeHidden();
  await expect(page).toHaveURL(/\/$/); // no ?tab= on the landing page

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("landing-setup-tab-other")).toBeFocused();
  await expect(page.getByText("Not on Gmail?")).toBeVisible();
});
