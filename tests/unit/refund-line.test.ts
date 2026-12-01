import { describe, expect, it } from "vitest";
import { refundLine } from "@/lib/purchases/refund-line";

const item = (over: Partial<Parameters<typeof refundLine>[0]> = {}) => ({
  itemStatus: "active" as const,
  returnStage: "requested" as const,
  refundAmount: "2499.00",
  refundExpectedBy: null,
  refundReceivedOn: null,
  ...over,
});
const opts = { amount: "2499.00", currency: "INR", today: "2026-03-15" };

describe("refund line under an item", () => {
  it("before pickup: waits for the pickup", () => {
    expect(refundLine(item(), opts)).toBe(
      "Refund of ₹2,499 once the item is picked up.",
    );
    expect(refundLine(item({ returnStage: "pickup_scheduled" }), opts)).toBe(
      "Refund of ₹2,499 once the item is picked up.",
    );
  });

  it("after pickup: waits for the store, not the pickup", () => {
    expect(refundLine(item({ returnStage: "picked_up" }), opts)).toBe(
      "Refund of ₹2,499 once the store starts it.",
    );
  });

  it("refund started: expected by a date, or late after it", () => {
    const started = item({
      returnStage: "refund_started",
      refundExpectedBy: "2026-03-20",
    });
    expect(refundLine(started, opts)).toBe(
      "Refund of ₹2,499 expected by 20 Mar 2026.",
    );
    expect(refundLine(started, { ...opts, today: "2026-03-21" })).toBe(
      "Refund of ₹2,499 was expected by 20 Mar 2026. It's late: contact the store if it doesn't arrive.",
    );
  });

  it("received, with the date when known", () => {
    expect(
      refundLine(
        item({ returnStage: "refunded", refundReceivedOn: "2026-03-18" }),
        opts,
      ),
    ).toBe("Refund of ₹2,499 received on 18 Mar 2026.");
  });

  it("rejected or called off: no refund due", () => {
    expect(refundLine(item({ returnStage: "rejected" }), opts)).toBe(
      "Return rejected by the store. No refund is due.",
    );
    expect(refundLine(item({ returnStage: "cancelled" }), opts)).toBe(
      "Return cancelled. No refund is due.",
    );
  });

  it("no amount known: still reads naturally", () => {
    expect(
      refundLine(item({ returnStage: "picked_up" }), { ...opts, amount: null }),
    ).toBe("Refund once the store starts it.");
  });
});
