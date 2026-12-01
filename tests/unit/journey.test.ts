import { describe, expect, it } from "vitest";
import {
  applyReturnStep,
  journeySteps,
  nextSteps,
  paidValues,
  pendingRefund,
  returnInProgress,
  type JourneyItem,
  type ReturnStep,
} from "@/lib/purchases/journey";

const fresh = (over: Partial<JourneyItem> = {}): JourneyItem => ({
  itemStatus: "active",
  quantity: 2,
  unitPrice: "499.00",
  returnType: null,
  returnStage: null,
  returnRequestedOn: null,
  pickupOn: null,
  pickedUpOn: null,
  refundStartedOn: null,
  refundExpectedBy: null,
  refundReceivedOn: null,
  refundAmount: null,
  replacementShippedOn: null,
  replacementDeliveredOn: null,
  returnClosedOn: null,
  ...over,
});

/** Applies steps in order, failing the test if one is rejected. */
function walk(
  item: JourneyItem,
  steps: [ReturnStep, string, string?][],
): JourneyItem {
  let current = item;
  for (const [step, on, amount] of steps) {
    const res = applyReturnStep(current, { step, on, amount });
    if (!res.ok) throw new Error(`${step}: ${res.error}`);
    current = { ...current, ...res.fields };
  }
  return current;
}

describe("refund journey", () => {
  it("requested → pickup → picked up → refund started → received", () => {
    const done = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["pickup_scheduled", "2026-03-12"],
      ["picked_up", "2026-03-12"],
      ["refund_started", "2026-03-13"],
      ["refund_received", "2026-03-18"],
    ]);
    expect(done).toMatchObject({
      itemStatus: "returned",
      returnType: "refund",
      returnStage: "refunded",
      returnRequestedOn: "2026-03-10",
      pickedUpOn: "2026-03-12",
      refundStartedOn: "2026-03-13",
      refundExpectedBy: "2026-03-20", // 7 days after the refund started
      refundReceivedOn: "2026-03-18",
      refundAmount: "998.00", // price × quantity by default
    });
    expect(returnInProgress(done)).toBe(false);
    expect(nextSteps(done)).toEqual(["undo"]);
  });

  it("steps can be skipped, never reversed", () => {
    const pickedUp = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["picked_up", "2026-03-11"],
    ]);
    expect(nextSteps(pickedUp)).toEqual([
      "refund_started",
      "refund_received",
      "return_rejected",
      "undo",
    ]);
    // A late "pickup scheduled" email can't move it back.
    expect(
      applyReturnStep(pickedUp, { step: "pickup_scheduled", on: "2026-03-12" })
        .ok,
    ).toBe(false);
    // "Got the refund" straight away fills in the refund start too.
    const done = walk(pickedUp, [["refund_received", "2026-03-15", "900"]]);
    expect(done).toMatchObject({
      returnStage: "refunded",
      refundStartedOn: "2026-03-15",
      refundAmount: "900",
    });
  });

  it("counts a pending refund until it arrives", () => {
    const started = walk(fresh(), [["start_refund", "2026-03-10", "750.50"]]);
    expect(pendingRefund(started)).toBe(750.5);
    const done = walk(started, [["refund_received", "2026-03-15"]]);
    expect(pendingRefund(done)).toBeNull();
  });
});

describe("replacement journey", () => {
  it("ends with the item back in use and a new delivery date", () => {
    const done = walk(fresh(), [
      ["start_replacement", "2026-03-10"],
      ["picked_up", "2026-03-11"],
      ["replacement_shipped", "2026-03-12"],
      ["replacement_delivered", "2026-03-14"],
    ]);
    expect(done).toMatchObject({
      itemStatus: "active",
      returnType: "replacement",
      returnStage: "replaced",
      replacementDeliveredOn: "2026-03-14",
      refundAmount: null,
    });
    // Back in use: it can be returned or kept again.
    expect(nextSteps(done)).toEqual([
      "start_refund",
      "start_replacement",
      "keep",
    ]);
    expect(pendingRefund(done)).toBeNull();
  });

  it("a refund step doesn't apply to a replacement", () => {
    const r = walk(fresh(), [["start_replacement", "2026-03-10"]]);
    expect(
      applyReturnStep(r, { step: "refund_received", on: "2026-03-11" }).ok,
    ).toBe(false);
  });
});

describe("cancellation", () => {
  it("tracks the refund straight away", () => {
    const c = walk(fresh(), [["cancel_order", "2026-03-02"]]);
    expect(c).toMatchObject({
      itemStatus: "cancelled",
      returnStage: "refund_started",
      refundExpectedBy: "2026-03-09",
      refundAmount: "998.00",
    });
    expect(nextSteps(c)).toEqual(["refund_received", "no_refund"]);
  });

  it("cash on delivery: nothing to refund", () => {
    const c = walk(fresh(), [
      ["cancel_order", "2026-03-02"],
      ["no_refund", "2026-03-02"],
    ]);
    expect(c).toMatchObject({ itemStatus: "cancelled", returnStage: null });
    expect(returnInProgress(c)).toBe(false);
  });
});

describe("keep and undo", () => {
  it("keep, then undo back to active", () => {
    const kept = walk(fresh(), [["keep", "2026-03-10"]]);
    expect(kept.itemStatus).toBe("kept");
    expect(nextSteps(kept)).toEqual(["undo"]);
    expect(walk(kept, [["undo", "2026-03-11"]])).toMatchObject({
      itemStatus: "active",
      returnStage: null,
    });
  });

  it("can't start a second return while one is under way", () => {
    const r = walk(fresh(), [["start_refund", "2026-03-10"]]);
    expect(
      applyReturnStep(r, { step: "start_refund", on: "2026-03-11" }).ok,
    ).toBe(false);
    expect(applyReturnStep(r, { step: "keep", on: "2026-03-11" }).ok).toBe(
      false,
    );
  });
});

describe("journeySteps (timeline)", () => {
  it("lists the path with dates for the steps reached", () => {
    const r = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["pickup_scheduled", "2026-03-12"],
    ]);
    expect(journeySteps(r)).toEqual([
      { stage: "requested", on: "2026-03-10", done: true },
      { stage: "pickup_scheduled", on: "2026-03-12", done: true },
      { stage: "picked_up", on: null, done: false },
      { stage: "refund_started", on: null, done: false },
      { stage: "refunded", on: null, done: false },
    ]);
  });

  it("a cancellation shows only the refund steps", () => {
    const c = walk(fresh(), [["cancel_order", "2026-03-02"]]);
    expect(journeySteps(c).map((s) => s.stage)).toEqual([
      "refund_started",
      "refunded",
    ]);
  });
});

describe("decision vs return status", () => {
  it("asking for a return is not a return; pickup is", () => {
    const asked = walk(fresh(), [["start_refund", "2026-03-10"]]);
    expect(asked).toMatchObject({
      itemStatus: "active",
      returnStage: "requested",
    });
    expect(returnInProgress(asked)).toBe(true);
    const scheduled = walk(asked, [["pickup_scheduled", "2026-03-12"]]);
    expect(scheduled.itemStatus).toBe("active");
    const gone = walk(scheduled, [["picked_up", "2026-03-12"]]);
    expect(gone.itemStatus).toBe("returned");
  });

  it("a refund started is not a refund received", () => {
    const started = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["refund_started", "2026-03-13"],
    ]);
    expect(started).toMatchObject({
      itemStatus: "returned",
      returnStage: "refund_started",
      refundReceivedOn: null,
    });
    expect(returnInProgress(started)).toBe(true);
    expect(pendingRefund(started)).toBe(998);
  });

  it("a replacement never marks the item returned", () => {
    const r = walk(fresh(), [
      ["start_replacement", "2026-03-10"],
      ["picked_up", "2026-03-11"],
    ]);
    expect(r.itemStatus).toBe("active");
  });
});

describe("cancelled and rejected returns", () => {
  it("cancel a return while the item is still here", () => {
    const r = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["pickup_scheduled", "2026-03-12"],
    ]);
    expect(nextSteps(r)).toContain("cancel_return");
    const off = walk(r, [["cancel_return", "2026-03-11"]]);
    expect(off).toMatchObject({
      itemStatus: "active",
      returnStage: "cancelled",
      returnClosedOn: "2026-03-11",
    });
    expect(returnInProgress(off)).toBe(false);
    expect(pendingRefund(off)).toBeNull();
    // Back in use: return again or keep.
    expect(nextSteps(off)).toEqual([
      "start_refund",
      "start_replacement",
      "keep",
    ]);
  });

  it("can't cancel a return once the item has gone back", () => {
    const r = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["picked_up", "2026-03-12"],
    ]);
    expect(nextSteps(r)).not.toContain("cancel_return");
    expect(
      applyReturnStep(r, { step: "cancel_return", on: "2026-03-13" }).ok,
    ).toBe(false);
  });

  it("the store rejects a return: item back in use, nothing owed", () => {
    const r = walk(fresh(), [
      ["start_refund", "2026-03-10"],
      ["picked_up", "2026-03-12"],
      ["return_rejected", "2026-03-15"],
    ]);
    expect(r).toMatchObject({
      itemStatus: "active",
      returnStage: "rejected",
      returnClosedOn: "2026-03-15",
    });
    expect(returnInProgress(r)).toBe(false);
    expect(pendingRefund(r)).toBeNull();
    // A late refund email can't revive a rejected return.
    expect(
      applyReturnStep(r, { step: "refund_received", on: "2026-03-16" }).ok,
    ).toBe(false);
    // The timeline shows how far it got and how it ended.
    expect(journeySteps(r)).toEqual([
      { stage: "requested", on: "2026-03-10", done: true },
      { stage: "picked_up", on: "2026-03-12", done: true },
      { stage: "rejected", on: "2026-03-15", done: true },
    ]);
    // A fresh return can start again.
    const again = walk(r, [["start_refund", "2026-03-16"]]);
    expect(again).toMatchObject({
      returnStage: "requested",
      returnClosedOn: null,
      pickedUpOn: null,
    });
  });

  it("an order cancellation can't be rejected", () => {
    const c = walk(fresh(), [["cancel_order", "2026-03-02"]]);
    expect(
      applyReturnStep(c, { step: "return_rejected", on: "2026-03-03" }).ok,
    ).toBe(false);
  });
});

describe("refund suggested: what was paid, not the list price", () => {
  it("one item gets the whole order total (after discount and shipping)", () => {
    expect(
      paidValues([{ quantity: 1, unitPrice: "1049.00" }], "1024.57"),
    ).toEqual(["1024.57"]);
  });

  it("several items share the total by price, to the paisa", () => {
    const shares = paidValues(
      [
        { quantity: 1, unitPrice: "799.00" },
        { quantity: 2, unitPrice: "100.00" },
        { quantity: 1, unitPrice: "0.01" },
      ],
      "900.00",
    );
    // List values 799 + 200 + 0.01 = 999.01, scaled to 900.
    expect(shares).toEqual(["719.82", "180.18", "0.00"]);
    expect(shares.reduce((a, v) => a + Number(v), 0)).toBeCloseTo(900, 5);
  });

  it("unknown when there's no total or an item has no price", () => {
    expect(paidValues([{ quantity: 1, unitPrice: "10.00" }], null)).toEqual([
      null,
    ]);
    expect(
      paidValues(
        [
          { quantity: 1, unitPrice: "10.00" },
          { quantity: 1, unitPrice: null },
        ],
        "15.00",
      ),
    ).toEqual([null, null]);
  });

  it("a return starts with the paid amount, else the list price", () => {
    const paid = walk(
      fresh({ quantity: 1, unitPrice: "1049.00", paidValue: "1024.57" }),
      [["start_refund", "2026-03-10"]],
    );
    expect(paid.refundAmount).toBe("1024.57");
    expect(pendingRefund(paid)).toBe(1024.57);
    const listed = walk(fresh(), [["start_refund", "2026-03-10"]]);
    expect(listed.refundAmount).toBe("998.00");
    // An amount the user types always wins.
    const typed = walk(fresh({ paidValue: "900.00" }), [
      ["start_refund", "2026-03-10", "850"],
    ]);
    expect(typed.refundAmount).toBe("850");
  });
});
