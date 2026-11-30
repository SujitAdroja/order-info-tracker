import { describe, expect, it } from "vitest";
import {
  bucketPurchases,
  tabsFor,
  type BucketablePurchase,
} from "@/lib/purchases/buckets";
import {
  applyStatusAction,
  derivePurchaseStatus,
} from "@/lib/purchases/status";

describe("applyStatusAction", () => {
  it("returned/cancelled leave already-gone items alone", () => {
    expect(
      applyStatusAction("returned", ["active", "cancelled", "kept"]),
    ).toEqual(["returned", "cancelled", "returned"]);
    expect(applyStatusAction("cancelled", ["active", "returned"])).toEqual([
      "cancelled",
      "returned",
    ]);
  });

  it("kept only touches active items", () => {
    expect(applyStatusAction("kept", ["active", "returned"])).toEqual([
      "kept",
      "returned",
    ]);
  });

  it("reopen makes everything active", () => {
    expect(applyStatusAction("reopen", ["returned", "kept"])).toEqual([
      "active",
      "active",
    ]);
  });
});

describe("derivePurchaseStatus (EC-DATE-11)", () => {
  it("partial return keeps the purchase active", () => {
    expect(derivePurchaseStatus(["returned", "active"], "active", false)).toBe(
      "active",
    );
  });
  it("all returned → returned; all cancelled → cancelled; mixed → returned", () => {
    expect(
      derivePurchaseStatus(["returned", "returned"], "active", false),
    ).toBe("returned");
    expect(derivePurchaseStatus(["cancelled"], "active", false)).toBe(
      "cancelled",
    );
    expect(
      derivePurchaseStatus(["cancelled", "returned"], "active", false),
    ).toBe("returned");
  });
  it("remaining items all kept → kept", () => {
    expect(derivePurchaseStatus(["kept", "returned"], "active", false)).toBe(
      "kept",
    );
  });
  it("active purchase with nothing left to track → expired, and back", () => {
    expect(derivePurchaseStatus(["active"], "active", true)).toBe("expired");
    expect(derivePurchaseStatus(["active"], "expired", false)).toBe("active");
  });
});

describe("dashboard tabs", () => {
  const today = "2026-03-10";
  // Delivered by default; order-tracking cases override the delivery fields.
  const p = (over: Partial<BucketablePurchase>): BucketablePurchase => ({
    status: "active",
    returnDeadline: null,
    returnsInProgress: 0,
    orderDate: "2026-03-01",
    shippingStatus: "ordered",
    deliveryDate: "2026-03-03",
    deliveryDateEstimated: false,
    ...over,
  });

  it("not delivered yet → On the way, while its expected date hasn't passed", () => {
    expect(tabsFor(p({ deliveryDate: null }), today)).toEqual(["orders"]);
    expect(
      tabsFor(
        p({
          shippingStatus: "shipped",
          deliveryDate: "2026-03-12",
          deliveryDateEstimated: true,
          returnDeadline: "2026-03-19",
        }),
        today,
      ),
    ).toEqual(["orders"]);
    expect(
      tabsFor(p({ status: "cancelled", deliveryDate: null }), today),
    ).toEqual(["history"]);
  });

  it("past its expected date → probably delivered: Delivered", () => {
    expect(
      tabsFor(
        p({
          deliveryDate: "2026-03-08",
          deliveryDateEstimated: true,
          returnDeadline: "2026-03-15",
        }),
        today,
      ),
    ).toEqual(["delivered"]);
  });

  it("sorts On the way by expected arrival, unknown dates last (newest first)", () => {
    const soon = p({ deliveryDate: "2026-03-11", deliveryDateEstimated: true });
    const later = p({
      deliveryDate: "2026-03-15",
      deliveryDateEstimated: true,
    });
    const unknownOld = p({ deliveryDate: null, orderDate: "2026-02-01" });
    const unknownNew = p({ deliveryDate: null, orderDate: "2026-03-08" });
    expect(
      bucketPurchases([unknownOld, later, unknownNew, soon], today).orders,
    ).toEqual([soon, later, unknownNew, unknownOld]);
  });

  it("delivered with the return window open → Delivered", () => {
    expect(tabsFor(p({ returnDeadline: "2026-03-10" }), today)).toEqual([
      "delivered",
    ]);
  });

  it("a return under way → Returns & refunds (and Delivered for the rest)", () => {
    expect(
      tabsFor(p({ status: "returned", returnsInProgress: 1 }), today),
    ).toEqual(["returns"]);
    expect(
      tabsFor(p({ returnDeadline: "2026-03-12", returnsInProgress: 1 }), today),
    ).toEqual(["delivered", "returns"]);
  });

  it("closed, kept, refunded, cancelled → History", () => {
    expect(tabsFor(p({ returnDeadline: "2026-03-09" }), today)).toEqual([
      "history",
    ]);
    expect(
      tabsFor(p({ status: "kept", returnDeadline: "2026-03-12" }), today),
    ).toEqual(["history"]);
    expect(tabsFor(p({ status: "returned" }), today)).toEqual(["history"]);
    expect(tabsFor(p({ status: "cancelled" }), today)).toEqual(["history"]);
  });

  it("sorts Delivered by deadline and Returns by refund due date", () => {
    const a = p({ returnDeadline: "2026-03-20" });
    const b = p({ returnDeadline: "2026-03-11" });
    expect(bucketPurchases([a, b], today).delivered).toEqual([b, a]);
    const r1 = p({ returnsInProgress: 1, refundExpectedBy: "2026-03-18" });
    const r2 = p({ returnsInProgress: 1, refundExpectedBy: "2026-03-12" });
    const r3 = p({ returnsInProgress: 1 });
    expect(bucketPurchases([r3, r1, r2], today).returns).toEqual([r2, r1, r3]);
  });
});
