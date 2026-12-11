import { expect, test, type Locator, type Page } from "@playwright/test";
import { addDaysISO, todayInTimeZone } from "../../lib/dates";
import { signUp } from "./helpers";

// Order journey: delivered → return (pickup, refund) or replacement, per item.
test.use({ timezoneId: "Asia/Kolkata" });
test.skip(({ isMobile }) => isMobile, "journey runs once (desktop)");
const today = () => todayInTimeZone("Asia/Kolkata");

function itemRow(page: Page, name: string): Locator {
  return page.getByTestId("item-row").filter({ hasText: name });
}

async function step(row: Locator, name: string) {
  const button = row.getByRole("button", { name, exact: true });
  const more = row.getByText("More options");
  // Skipping ahead and ways out sit under "More options".
  await expect(button.or(more).first()).toBeVisible();
  if (!(await button.isVisible())) await more.click();
  await button.click();
}

/** A one-item order: its card has no name (the page title says it). */
function onlyItem(page: Page): Locator {
  return page.getByTestId("item-row");
}

test("track a return to the refund, and a replacement, per item", async ({
  page,
}) => {
  await signUp(page);
  await page.goto("/add");
  await page.getByLabel("Store").fill("Croma");
  await page.getByLabel("Order date").fill(addDaysISO(today(), -3));
  await page.getByLabel("Delivery date").fill(addDaysISO(today(), -1));
  await page.getByLabel("Item name").fill("Mixer grinder");
  await page.getByLabel("Price").fill("2499");
  await page.getByRole("button", { name: "Add another item" }).click();
  await page.getByLabel("Item name").nth(1).fill("Spare jar");
  await page.getByLabel("Price").nth(1).fill("599");
  await page.getByRole("button", { name: "Save purchase" }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
  const url = page.url();

  // Unknown window → 7-day estimate, never "needs review".
  await expect(page.getByTestId("return-deadline")).toBeVisible();
  await page.getByText("Order details").click();
  await expect(page.getByText("our estimate")).toBeVisible();

  // Return the mixer for a refund (amount prefilled from its price).
  const mixer = itemRow(page, "Mixer grinder");
  await step(mixer, "Return for refund");
  await expect(mixer.getByLabel("Refund amount")).toHaveValue("2499.00");
  await mixer.getByRole("button", { name: "Save" }).click();
  await expect(
    mixer.getByTestId("journey-step").filter({ hasText: "Return requested" }),
  ).toHaveAttribute("data-done", "true");

  // Pickup tomorrow, then picked up.
  await step(mixer, "Pickup scheduled");
  await mixer.getByLabel("Pickup on").fill(addDaysISO(today(), 1));
  await mixer.getByRole("button", { name: "Save" }).click();
  await expect(
    mixer.getByTestId("journey-step").filter({ hasText: "Pickup scheduled" }),
  ).toHaveAttribute("data-done", "true");
  await step(mixer, "Picked up");
  // Gone back: the refund now waits for the store, not the pickup.
  await expect(mixer.getByTestId("refund-status")).toHaveText(
    "Refund of ₹2,499 once the store starts it.",
  );
  await step(mixer, "Refund started");
  await expect(mixer.getByTestId("refund-status")).toContainText(`expected by`);

  // Dashboard: the refund is pending; the jar is still returnable.
  await page.goto("/dashboard?tab=returns");
  const card = page.getByTestId("purchase-card");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("return-stage")).toHaveText("Refund started");
  await expect(page.getByTestId("refund-pending")).toContainText("₹2,499");
  await page.goto("/dashboard?tab=delivered");
  await expect(page.getByTestId("purchase-card")).toHaveCount(1);

  // Refund arrives.
  await page.goto(url);
  await step(itemRow(page, "Mixer grinder"), "Got the refund");
  await itemRow(page, "Mixer grinder")
    .getByRole("button", { name: "Save" })
    .click();
  await expect(
    itemRow(page, "Mixer grinder").getByTestId("refund-status"),
  ).toContainText("received");

  // The jar gets replaced; once the new one arrives it's back in use.
  const jar = itemRow(page, "Spare jar");
  await step(jar, "Replace");
  await step(jar, "Picked up");
  await step(jar, "Replacement shipped");
  await step(jar, "Replacement arrived");
  await jar.getByRole("button", { name: "Save" }).click();
  await expect(
    jar
      .getByTestId("journey-step")
      .filter({ hasText: "Replacement delivered" }),
  ).toHaveAttribute("data-done", "true");
  await expect(jar.getByRole("button", { name: "Keeping it" })).toBeVisible();

  // The order's history keeps every step, newest first.
  const history = page.getByTestId("history-event");
  await expect(history.first()).toContainText(
    "Spare jar: Replacement delivered",
  );
  for (const line of [
    "Mixer grinder: Return requested",
    "Mixer grinder: Pickup scheduled",
    "Mixer grinder: Picked up",
    "Mixer grinder: Refund started",
    "Mixer grinder: Refund received",
    "Order added",
  ]) {
    await expect(history.filter({ hasText: line })).toHaveCount(1);
  }
  await expect(history.last()).toContainText("by you");

  // Nothing under way any more.
  await page.goto("/dashboard?tab=returns");
  await expect(page.getByTestId("purchase-card")).toHaveCount(0);
});

test("a cancelled order tracks its refund, or closes if nothing was paid", async ({
  page,
}) => {
  await signUp(page);
  await page.goto("/add");
  await page.getByLabel("Store").fill("Myntra");
  await page.getByLabel("Order date").fill(today());
  await page.getByLabel("Item name").fill("Running shoes");
  await page.getByLabel("Price").fill("1999");
  await page.getByRole("button", { name: "Save purchase" }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);

  // Not delivered yet: the only item step is "Order cancelled".
  const shoes = onlyItem(page);
  await expect(
    shoes.getByRole("button", { name: "Return for refund" }),
  ).toHaveCount(0);
  await step(shoes, "Order cancelled");
  await expect(shoes.getByTestId("refund-status")).toContainText("₹1,999");

  await page.goto("/dashboard?tab=returns");
  await expect(page.getByTestId("purchase-card")).toHaveCount(1);

  // Cash on delivery: nothing to refund → History.
  await page.getByTestId("purchase-card").click();
  await step(onlyItem(page), "Nothing was paid");
  await expect(onlyItem(page).getByTestId("refund-status")).toHaveCount(0);
  await page.goto("/dashboard?tab=history");
  await expect(page.getByTestId("purchase-card")).toHaveCount(1);
});

test("a return can be called off, or rejected by the store", async ({
  page,
}) => {
  await signUp(page);
  await page.goto("/add");
  await page.getByLabel("Store").fill("Croma");
  await page.getByLabel("Order date").fill(addDaysISO(today(), -3));
  await page.getByLabel("Delivery date").fill(addDaysISO(today(), -1));
  await page.getByLabel("Item name").fill("Table fan");
  await page.getByLabel("Price").fill("1899");
  await page.getByRole("button", { name: "Save purchase" }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
  const fan = onlyItem(page);

  // Asked for a return, then changed my mind: still mine, still returnable.
  await step(fan, "Return for refund");
  await fan.getByRole("button", { name: "Save" }).click();
  await step(fan, "Cancel return");
  await expect(
    fan.getByTestId("journey-step").filter({ hasText: "Return cancelled" }),
  ).toHaveAttribute("data-done", "true");
  await expect(fan.getByTestId("refund-status")).toHaveText(
    "Return cancelled. No refund is due.",
  );
  await expect(
    fan.getByRole("button", { name: "Return for refund" }),
  ).toBeVisible();
  await page.goto("/dashboard?tab=returns");
  await expect(page.getByTestId("purchase-card")).toHaveCount(0);
  await page.goto("/dashboard?tab=delivered");
  await expect(page.getByTestId("purchase-card")).toHaveCount(1);

  // Returned again; the store rejects it after pickup: back in use, no refund due.
  await page.getByTestId("purchase-card").click();
  await step(fan, "Return for refund");
  await fan.getByRole("button", { name: "Save" }).click();
  await step(fan, "Picked up");
  await expect(
    page.getByTestId("status-badge").filter({ visible: true }),
  ).toHaveText("Returned");
  await step(fan, "Store rejected it");
  await expect(
    fan.getByTestId("journey-step").filter({ hasText: "Return rejected" }),
  ).toHaveAttribute("data-done", "true");
  await expect(fan.getByTestId("refund-status")).toHaveText(
    "Return rejected by the store. No refund is due.",
  );
  await expect(
    page.getByTestId("status-badge").filter({ visible: true }),
  ).toHaveText("Active");
  await page.goto("/dashboard?tab=returns");
  await expect(page.getByTestId("purchase-card")).toHaveCount(0);
});
