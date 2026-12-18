import { describe, expect, it } from "vitest";
import {
  computeAnalytics,
  computeRightNow,
  currenciesIn,
  periodStart,
  type AnalyticsItem,
  type AnalyticsPurchase,
} from "@/lib/analytics/compute";

const TODAY = "2026-12-17";
let n = 0;

function item(over: Partial<AnalyticsItem> = {}): AnalyticsItem {
  return {
    name: "Kettle",
    category: null,
    quantity: 1,
    unitPrice: "1000.00",
    itemStatus: "active",
    returnType: null,
    returnStage: null,
    returnRequestedOn: null,
    refundAmount: null,
    refundExpectedBy: null,
    refundReceivedOn: null,
    ...over,
  };
}
function order(over: Partial<AnalyticsPurchase> = {}): AnalyticsPurchase {
  return {
    id: `p${++n}`,
    storeName: "Amazon",
    currency: "INR",
    totalAmount: "1000.00",
    orderDate: "2026-12-01",
    orderDateEstimated: false,
    status: "active",
    returnDeadline: null,
    shippingStatus: "ordered",
    deliveryDate: null,
    deliveryDateEstimated: false,
    items: [item()],
    ...over,
  };
}
const refunded = (over: Partial<AnalyticsItem> = {}) =>
  item({
    itemStatus: "returned",
    returnType: "refund",
    returnStage: "refunded",
    refundAmount: "1000.00",
    returnRequestedOn: "2026-12-03",
    refundReceivedOn: "2026-12-09",
    ...over,
  });

describe("periods", () => {
  it("are whole calendar months ending with this one", () => {
    expect(periodStart("3m", TODAY)).toBe("2026-10-01");
    expect(periodStart("12m", TODAY)).toBe("2026-01-01");
    expect(periodStart("all", TODAY)).toBeNull();
  });

  it("leave earlier orders out and show empty months", () => {
    const a = computeAnalytics(
      [order(), order({ orderDate: "2026-09-30" })],
      "3m",
      TODAY,
    );
    expect(a.totals.orders).toBe(1);
    expect(a.bars.map((b) => [b.key, b.ordered])).toEqual([
      ["2026-10", 0],
      ["2026-11", 0],
      ["2026-12", 1000],
    ]);
  });

  it("compare this month with last month up to the same day", () => {
    const orders = [
      order({ totalAmount: "700.00" }),
      order({ orderDate: "2026-11-17", totalAmount: "900.00" }),
      order({ orderDate: "2026-11-02", items: [refunded()] }),
      order({ orderDate: "2026-11-18", totalAmount: "5000.00" }), // later
      order({ orderDate: "2026-11-03", status: "cancelled" }),
    ];
    const a = computeAnalytics(orders, "1m", TODAY);
    expect(a.totals.spent).toBe(700);
    expect(a.lastMonthSpent).toBe(900);
    expect(computeAnalytics(orders, "3m", TODAY).lastMonthSpent).toBeNull();
    expect(computeAnalytics([order()], "1m", TODAY).lastMonthSpent).toBeNull();
  });

  it("switch to years for a long history", () => {
    const a = computeAnalytics(
      [order({ orderDate: "2024-02-10" }), order()],
      "all",
      TODAY,
    );
    expect(a.bars.map((b) => [b.key, b.unit, b.ordered])).toEqual([
      ["2024", "year", 1000],
      ["2025", "year", 0],
      ["2026", "year", 1000],
    ]);
  });
});

describe("money", () => {
  it("spent = ordered − refunded, in totals, months and stores", () => {
    const a = computeAnalytics(
      [
        order({ items: [refunded()] }),
        order({ totalAmount: "2500.50", storeName: "Myntra" }),
      ],
      "12m",
      TODAY,
    );
    expect(a.totals).toMatchObject({
      ordered: 3500.5,
      refunded: 1000,
      spent: 2500.5,
      averageOrder: 1750.25,
    });
    expect(a.bars.at(-1)).toMatchObject({ ordered: 3500.5, spent: 2500.5 });
    expect(a.stores.map((s) => [s.name, s.spent])).toEqual([
      ["Myntra", 2500.5],
      ["Amazon", 0],
    ]);
  });

  it("a refund that hasn't arrived isn't money back yet", () => {
    const a = computeAnalytics(
      [order({ items: [refunded({ returnStage: "refund_started" })] })],
      "12m",
      TODAY,
    );
    expect(a.totals).toMatchObject({ refunded: 0, spent: 1000 });
    expect(a.returns.returned).toBe(1);
  });

  it("leaves cancelled orders out, and a cancelled item's share", () => {
    const a = computeAnalytics(
      [
        order({ status: "cancelled", items: [] }),
        order({
          items: [
            refunded({ itemStatus: "cancelled", unitPrice: "1000.00" }),
            item({ unitPrice: "3000.00" }),
          ],
          totalAmount: "2000.00", // half price: 500 + 1500
        }),
      ],
      "12m",
      TODAY,
    );
    expect(a.cancelledOrders).toBe(1);
    expect(a.totals).toMatchObject({
      orders: 1,
      ordered: 1500,
      refunded: 0,
      spent: 1500,
    });
    expect(a.returns.items).toBe(1);
  });

  it("uses item prices without a total, and reports orders with neither", () => {
    const a = computeAnalytics(
      [
        order({ totalAmount: null, items: [item({ quantity: 2 })] }),
        order({ totalAmount: null, items: [item({ unitPrice: null })] }),
      ],
      "12m",
      TODAY,
    );
    expect(a.totals).toMatchObject({ orders: 2, pricedOrders: 1 });
    expect(a.totals.ordered).toBe(2000);
    expect(a.unpricedOrders).toBe(1);
  });

  it("never gives back more than was ordered", () => {
    const a = computeAnalytics(
      [order({ items: [refunded({ refundAmount: "1200.00" })] })],
      "12m",
      TODAY,
    );
    expect(a.totals).toMatchObject({ refunded: 1000, spent: 0 });
  });
});

describe("breakdowns", () => {
  it("joins a store's spellings by case and groups the long tail", () => {
    const stores = ["Amazon", "AMAZON ", "A", "B", "C", "D", "E", "F", "G"];
    const a = computeAnalytics(
      stores.map((storeName) => order({ storeName })),
      "12m",
      TODAY,
    );
    expect(a.stores[0]).toMatchObject({ name: "Amazon", orders: 2 });
    expect(a.stores).toHaveLength(6);
    expect(a.otherStores).toMatchObject({ stores: 2, orders: 2, spent: 2000 });
  });

  it("categories add up to the total spent, unknown ones last", () => {
    const a = computeAnalytics(
      [
        order({
          totalAmount: "1500.00",
          items: [
            item({ category: "fashion" }),
            item({ category: "home", unitPrice: "2000.00" }),
          ],
        }),
        order({ totalAmount: "9000.00" }),
        order({ items: [refunded({ category: "beauty" })] }),
      ],
      "12m",
      TODAY,
    );
    expect(a.categories).toEqual([
      { category: "home", spent: 1000 },
      { category: "fashion", spent: 500 },
      { category: null, spent: 9000 },
    ]);
  });

  it("shows no categories when nothing has one", () => {
    expect(computeAnalytics([order()], "12m", TODAY).categories).toEqual([]);
  });

  it("times refunds, and deliveries with known dates only", () => {
    const a = computeAnalytics(
      [
        order({ items: [refunded()], deliveryDate: "2026-12-04" }),
        order({ deliveryDate: "2026-12-30", deliveryDateEstimated: true }),
      ],
      "12m",
      TODAY,
    );
    expect(a.returns).toMatchObject({ refundDays: 6, rate: 0.5 });
    expect(a.delivery).toEqual({ days: 3, orders: 1 });
  });
});

describe("right now", () => {
  it("counts refunds owed, including for cancelled orders, and late ones", () => {
    const due = refunded({
      returnStage: "refund_started",
      refundReceivedOn: null,
      refundExpectedBy: "2026-12-10",
    });
    const now = computeRightNow(
      [
        order({ items: [due] }),
        order({
          status: "cancelled",
          items: [
            { ...due, itemStatus: "cancelled", refundExpectedBy: "2026-12-20" },
          ],
        }),
        order({ items: [refunded()] }),
      ],
      TODAY,
    );
    expect(now).toMatchObject({
      refundDue: 2000,
      refundsDue: 2,
      refundsLate: 1,
    });
  });

  it("values only undecided items inside an open return window", () => {
    const open = { deliveryDate: "2026-12-12", returnDeadline: "2026-12-19" };
    const now = computeRightNow(
      [
        order({
          ...open,
          totalAmount: "2000.00",
          items: [item(), item({ itemStatus: "kept" })],
        }),
        order({ ...open, returnDeadline: "2026-12-16" }),
        order(), // on its way
      ],
      TODAY,
    );
    expect(now).toMatchObject({ returnable: 1000, returnableOrders: 1 });
  });
});

it("lists currencies by use, unknown ones under the user's own", () => {
  expect(
    currenciesIn(
      [{ currency: "USD" }, { currency: null }, { currency: "INR" }],
      "INR",
    ),
  ).toEqual(["INR", "USD"]);
});
