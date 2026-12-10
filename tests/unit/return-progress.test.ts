import { describe, expect, it } from "vitest";
import { classifyEmail } from "@/lib/ingest/classify";
import {
  isRefundCompleted,
  readReturnProgress,
} from "@/lib/ingest/return-progress";
import { isSameStore } from "@/lib/ingest/store-match";

const read = (body: string, subject = "Update on your refund request") =>
  readReturnProgress(subject, body, "2026-12-09");

describe("readReturnProgress", () => {
  it("reads 'out for pickup' as a pickup that day, whatever the footer says", () => {
    const today = { step: "pickup_scheduled", on: "2026-12-09" };
    const line =
      "The shipment for your refund request against Order ID #U123456 is now out for pickup.";
    expect(read(line)).toEqual(today);
    expect(
      read(
        `${line}\nThe refund will be credited to your account after pickup.`,
      ),
    ).toEqual(today);
    // Wrapped plain text.
    expect(
      read("The shipment for your refund is now out\nfor pickup."),
    ).toEqual(today);
  });

  it("uses the stated pickup day, and none when there isn't one", () => {
    const on = (body: string) => {
      const p = read(body);
      return p?.step === "pickup_scheduled" ? p.on : p;
    };
    expect(on("Your pickup is scheduled for 12 December 2026.")).toBe(
      "2026-12-12",
    );
    expect(on("Your item will be picked up tomorrow.")).toBe("2026-12-10");
    expect(on("Pickup has been scheduled.")).toBeNull();
    expect(
      on("Pickup for your order of 1 December 2026 has been scheduled."),
    ).toBeNull();
  });

  it("tells picked up from 'once it has been picked up'", () => {
    expect(read("Your item has been picked up.")).toEqual({
      step: "picked_up",
    });
    expect(
      read("We start the refund once your item\nhas been picked up."),
    ).toBeNull();
  });

  it("a received refund request is a request, not money", () => {
    expect(read("", "Your refund request has been received")).toEqual({
      step: "requested",
    });
    expect(read("We have received your refund request.")).toEqual({
      step: "requested",
    });
  });

  it("leaves emails where the refund moved alone", () => {
    for (const body of [
      "Your item was picked up. Your refund has been initiated.",
      "We have initiated a refund for your returned item.",
      "Your item was picked up. ₹500 has been credited to your bank account.",
    ])
      expect(read(body)).toBeNull();
    expect(read("Your item was picked up.", "Refund of ₹500 processed")).toBe(
      null,
    );
  });

  it("'out for pickup' in the subject is a return, not a new order", () => {
    expect(classifyEmail("Out for pickup: your order U123456", "")).toBe(
      "return_initiated",
    );
  });
});

describe("isRefundCompleted", () => {
  it.each([
    "Your refund has been credited.",
    "Your refund of Rs. 500 has been credited to your account.",
    "Refund for your cancelled order has been credited",
    "₹1,332.00 has been credited to your bank account.",
    "Refund completed",
    "Your refund was successful.",
    "Your refund has been credited and will show in your statement in 5 days.",
  ])("arrived: %s", (s) => {
    expect(isRefundCompleted(s, "")).toBe(true);
    expect(isRefundCompleted("Update", s)).toBe(true);
  });

  it.each([
    "Your refund has been initiated and will be credited in 5 days.",
    "Your refund has been initiated and will\nbe credited to your account.",
    "Refund initiated. The amount should be credited to your card by Friday.",
    "Your refund is expected to be credited to your account soon.",
    "Refund initiated: credited to your account within 5-7 days",
    "Your refund has been successfully initiated.",
    "Once the refund is credited to your account, we'll tell you.",
  ])("still coming: %s", (s) => {
    expect(isRefundCompleted("Update", s)).toBe(false);
  });
});

describe("isSameStore", () => {
  const email = {
    store: null,
    storeName: "acmefashion.com",
    fromDomain: "mail.acmefashion.com",
  };
  const saved = (storeName: string, storeId: string | null = null) => ({
    storeName,
    storeId,
  });

  it("accepts another spelling of the same name", () => {
    expect(isSameStore(saved("Acme Fashion"), email)).toBe(true);
    // The email's display name is something else; its domain agrees.
    expect(
      isSameStore(saved("Acme Fashion"), { ...email, storeName: "Care Team" }),
    ).toBe(true);
  });

  it("rejects part of a name, other stores and shared senders", () => {
    expect(isSameStore(saved("Acme"), email)).toBe(false);
    expect(isSameStore(saved("Other Shop"), email)).toBe(false);
    expect(
      isSameStore(saved("Acme"), {
        store: null,
        storeName: "Care",
        fromDomain: "acme.shopmail.com",
      }),
    ).toBe(false);
  });

  it("known stores are compared by id", () => {
    const store = { id: "s1", name: "Acme Fashion" };
    expect(isSameStore(saved("X", "s1"), { ...email, store })).toBe(true);
    expect(isSameStore(saved("Acme Fashion", "s2"), { ...email, store })).toBe(
      false,
    );
  });
});
