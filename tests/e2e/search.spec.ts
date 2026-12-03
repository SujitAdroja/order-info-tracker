import { expect, test, type Page } from "@playwright/test";
import { addDaysISO, todayInTimeZone } from "../../lib/dates";
import { signUp } from "./helpers";

// Dashboard search: store, item or order number, across every list.
test.use({ timezoneId: "Asia/Kolkata" });
const today = () => todayInTimeZone("Asia/Kolkata");

async function add(
  page: Page,
  p: { store: string; item: string; delivered?: boolean; orderNo?: string },
) {
  await page.goto("/add");
  await page.getByLabel("Store").fill(p.store);
  await page.getByLabel("Order date").fill(addDaysISO(today(), -2));
  if (p.delivered)
    await page.getByLabel("Delivery date").fill(addDaysISO(today(), -1));
  await page.getByLabel("Return window (days)").fill("10");
  await page.getByLabel("Item name").fill(p.item);
  if (p.orderNo) await page.getByLabel("Order number").fill(p.orderNo);
  await page.getByRole("button", { name: "Save purchase" }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
}

test("search finds orders in any list and keeps the query in the URL", async ({
  page,
}) => {
  await signUp(page);
  await add(page, { store: "Myntra", item: "Running shoes" });
  await add(page, {
    store: "Croma",
    item: "Mixer grinder",
    delivered: true,
    orderNo: "CR-55501",
  });
  await page.goto("/dashboard");

  const box = page.getByRole("searchbox", {
    name: "Search orders and returns",
  });
  const cards = page.getByTestId("purchase-card");
  const summary = page.getByTestId("search-summary");

  // An item on the way, found from the Delivered tab's view of the page.
  await box.fill("shoes");
  await expect(summary).toHaveText(/1 order matches “shoes”/);
  await expect(page).toHaveURL(/[?&]q=shoes/);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Running shoes");
  await expect(page.getByRole("heading", { name: /On the way/ })).toBeVisible();

  // Order number without its dash; the match is under Delivered.
  await box.fill("cr55501");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Mixer grinder");
  await expect(page.getByRole("heading", { name: /Delivered/ })).toBeVisible();

  // Nothing found.
  await box.fill("laptop");
  await expect(summary).toHaveText(/No orders match “laptop”/);
  await expect(cards).toHaveCount(0);

  // A refresh keeps the search; Escape clears it and the tabs come back.
  await box.fill("croma");
  await expect(page).toHaveURL(/[?&]q=croma/);
  await page.reload();
  await expect(box).toHaveValue("croma");
  await expect(cards).toHaveCount(1);
  await box.press("Escape");
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(
    page.getByRole("navigation", { name: "Purchase lists" }),
  ).toBeVisible();
  await expect(box).toHaveValue("");

  // "/" jumps to the box.
  await page.locator("body").click();
  await page.keyboard.press("/");
  await expect(box).toBeFocused();
});
