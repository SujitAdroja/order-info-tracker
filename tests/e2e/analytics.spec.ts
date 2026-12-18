import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { addDaysISO, todayInTimeZone } from "../../lib/dates";
import { signUp } from "./helpers";

// Analytics: what was ordered, refunded and spent, from the user's orders.
test.use({ timezoneId: "Asia/Kolkata" });
const today = () => todayInTimeZone("Asia/Kolkata");

async function addOrder(
  page: Page,
  o: { store: string; item: string; price: string },
) {
  await page.goto("/add");
  await page.getByLabel("Store").fill(o.store);
  await page.getByLabel("Order date").fill(addDaysISO(today(), -3));
  await page.getByLabel("Delivery date").fill(addDaysISO(today(), -1));
  await page.getByLabel("Item name").fill(o.item);
  await page.getByLabel("Price").fill(o.price);
  await page.getByRole("button", { name: "Save purchase" }).click();
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
}

test("analytics adds up orders and refunds", async ({ page }) => {
  await signUp(page);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Analytics" })
    .click();
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.getByText("Nothing to analyse yet")).toBeVisible();

  await addOrder(page, {
    store: "Croma",
    item: "Mixer grinder with three steel jars and a very long product name",
    price: "2499",
  });
  await addOrder(page, { store: "Myntra", item: "Shirt", price: "1000" });

  // Return the shirt: owed first, money back only once it arrives.
  await page
    .getByRole("button", { name: "Return for refund", exact: true })
    .click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByTestId("journey-step").filter({ hasText: "Return requested" }),
  ).toHaveAttribute("data-done", "true");
  const order = page.url();
  await page.goto("/analytics");
  await expect(page.getByTestId("refund-due")).toContainText("₹1,000");
  await expect(page.getByTestId("returnable")).toContainText("₹2,499");
  await expect(page.getByTestId("total-spent")).toContainText("₹3,499");

  await page.goto(order);
  await page
    .getByRole("button", { name: "Got the refund", exact: true })
    .click();
  await page.getByRole("button", { name: "Save" }).click();
  // Saved before leaving the page.
  await expect(
    page.getByTestId("journey-step").filter({ hasText: "Refund received" }),
  ).toHaveAttribute("data-done", "true");

  await page.goto("/analytics");
  await expect(page.getByTestId("refund-due")).toHaveCount(0);
  await expect(page.getByTestId("total-ordered")).toContainText("₹3,499");
  await expect(page.getByTestId("total-refunded")).toContainText("₹1,000");
  await expect(page.getByTestId("total-spent")).toContainText("₹2,499");
  await expect(page.getByTestId("return-rate")).toContainText("1 of 2");
  await expect(
    page.getByRole("list", { name: "Spending by store" }),
  ).toContainText("Croma");

  // The period is in the address, so it survives a refresh.
  await page.getByRole("link", { name: /^3 mo/ }).click();
  await expect(page).toHaveURL(/period=3m/);
  await page.getByText("See the numbers").click();
  await expect(page.getByTestId("spending-table").getByRole("row")).toHaveCount(
    4,
  );

  // This month: straight to the totals, no one-bar chart.
  await page.getByRole("link", { name: "This month" }).click();
  await expect(page).toHaveURL(/period=1m/);
  await expect(page.getByRole("link", { name: "This month" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByTestId("spending-table")).toHaveCount(0);

  // Fits the screen (a long item name mustn't widen it), and is accessible
  // in both themes.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveClass(new RegExp(colorScheme));
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(violations.map((v) => `${colorScheme}: ${v.id}`)).toEqual([]);
  }
});

test("analytics needs a sign-in", async ({ page }) => {
  await page.goto("/analytics");
  await expect(page).toHaveURL(/\/login/);
});
