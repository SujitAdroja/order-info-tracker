import { describe, expect, it } from "vitest";
import {
  matchesSearch,
  normalizeSearch,
  searchPurchases,
  searchTerms,
} from "@/lib/purchases/search";

const shoes = {
  storeName: "Amazon",
  itemNames: ["Running shoes", "Socks"],
  externalOrderId: "403-1234567-8901234",
};
const mug = {
  storeName: "Myntra",
  itemNames: ["Café mug"],
  externalOrderId: null,
};

describe("purchase search", () => {
  it("normalizes case, accents and spaces", () => {
    expect(normalizeSearch("  Café   MUG ")).toBe("cafe mug");
    expect(searchTerms("  ")).toEqual([]);
    expect(searchTerms(null)).toEqual([]);
    expect(searchTerms("Amazon  Shoes")).toEqual(["amazon", "shoes"]);
  });

  it("matches store, any item and order number", () => {
    expect(matchesSearch(shoes, searchTerms("amazon"))).toBe(true);
    expect(matchesSearch(shoes, searchTerms("socks"))).toBe(true);
    expect(matchesSearch(shoes, searchTerms("403-1234567"))).toBe(true);
    expect(matchesSearch(mug, searchTerms("cafe"))).toBe(true);
    expect(matchesSearch(mug, searchTerms("café"))).toBe(true);
  });

  it("needs every word, in any order", () => {
    expect(matchesSearch(shoes, searchTerms("shoes amazon"))).toBe(true);
    expect(matchesSearch(shoes, searchTerms("shoes myntra"))).toBe(false);
  });

  it("finds order numbers without dashes or spaces", () => {
    expect(matchesSearch(shoes, searchTerms("4031234567"))).toBe(true);
    expect(matchesSearch(shoes, searchTerms("403 1234567 8901234"))).toBe(true);
    expect(matchesSearch(mug, searchTerms("403"))).toBe(false);
  });

  it("filters a list, and an empty query keeps everything", () => {
    expect(searchPurchases([shoes, mug], "mug")).toEqual([mug]);
    expect(searchPurchases([shoes, mug], "")).toEqual([shoes, mug]);
    expect(searchPurchases([shoes, mug], "laptop")).toEqual([]);
  });
});
