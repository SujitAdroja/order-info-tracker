import { describe, expect, it } from "vitest";
import {
  describeEvent,
  eventMeta,
  type PurchaseEventView,
} from "@/lib/purchases/events";

const ev = (over: Partial<PurchaseEventView>): PurchaseEventView => ({
  id: "e1",
  kind: "created",
  source: "user",
  occurredOn: "2026-03-03",
  before: null,
  after: null,
  itemName: null,
  ...over,
});

describe("order history lines", () => {
  it("says where a change came from", () => {
    expect(describeEvent(ev({ source: "email" }))).toBe(
      "Order added from an email",
    );
    expect(eventMeta(ev({ source: "email" }))).toBe(
      "3 Mar 2026 · from an email",
    );
    expect(eventMeta(ev({}))).toBe("3 Mar 2026 · by you");
  });

  it("names the item for return steps", () => {
    expect(
      describeEvent(
        ev({ kind: "return", itemName: "Kettle", after: "start_refund" }),
      ),
    ).toBe("Kettle: Return requested");
    expect(
      describeEvent(ev({ kind: "return", after: "return_rejected" })),
    ).toBe("Return rejected by the store");
  });

  it("describes delivery and edits in plain words", () => {
    expect(describeEvent(ev({ kind: "fulfillment", after: "shipped" }))).toBe(
      "Shipped",
    );
    expect(describeEvent(ev({ kind: "fulfillment", after: "ordered" }))).toBe(
      "Not delivered yet",
    );
    expect(describeEvent(ev({ kind: "delivered" }))).toBe("Delivered");
    expect(
      describeEvent(ev({ kind: "edited", after: "orderDate,items" })),
    ).toBe("You edited the order date, items");
  });
});
