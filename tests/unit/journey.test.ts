import { describe, expect, it } from "vitest";
import {
  applyReturnStep,
  journeySteps,
  nextSteps,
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
