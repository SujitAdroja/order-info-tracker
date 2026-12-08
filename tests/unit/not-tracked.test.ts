import { describe, expect, it } from "vitest";
import { EMAIL_UNDERSTANDING_SYSTEM_PROMPT } from "@/lib/ingest/ai/prompt";
import { isNotTrackedSender } from "@/lib/ingest/not-tracked";

// Owner decision (8 Dec 2026): only physical products are tracked.

describe("isNotTrackedSender", () => {
  it("tickets, travel, rides, food delivery and newsletters", () => {
    for (const d of [
      "redbus.in",
      "irctc.co.in",
      "makemytrip.com",
      "goindigo.in",
      "bookmyshow.com",
      "uber.com",
      "swiggy.in",
      "zomato.com",
      "medium.com",
    ])
      expect(isNotTrackedSender(d)).toBe(true);
  });

  it("subdomains and case count; look-alikes and stores don't", () => {
    expect(isNotTrackedSender("mail.redbus.in")).toBe(true);
    expect(isNotTrackedSender("Info.Swiggy.IN")).toBe(true);
    expect(isNotTrackedSender("notredbus.in")).toBe(false);
    expect(isNotTrackedSender("redbus.in.example.com")).toBe(false);
    for (const d of [
      "amazon.in",
      "flipkart.com",
      "blinkit.com",
      "zeptonow.com",
    ])
      expect(isNotTrackedSender(d)).toBe(false);
    expect(isNotTrackedSender(null)).toBe(false);
    expect(isNotTrackedSender("")).toBe(false);
  });

  it("the AI is told bookings and services aren't orders", () => {
    expect(EMAIL_UNDERSTANDING_SYSTEM_PROMPT).toMatch(
      /tickets[\s\S]*food delivery[\s\S]*Only physical products are tracked/,
    );
  });
});
