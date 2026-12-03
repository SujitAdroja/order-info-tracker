/**
 * Dashboard search: finds purchases by store, item name or order number,
 * across every list (on the way, delivered, returns, history).
 */

export type SearchablePurchase = {
  storeName: string;
  itemNames: string[];
  externalOrderId: string | null;
};

/** Longest query we act on; longer input is cut. */
export const MAX_QUERY_LENGTH = 100;

/** Lower case, accents removed, spaces collapsed: "Café  Mug" → "cafe mug". */
export function normalizeSearch(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The query as words to find, or [] when there's nothing to search for. */
export function searchTerms(query: string | null | undefined): string[] {
  if (!query) return [];
  const q = normalizeSearch(query.slice(0, MAX_QUERY_LENGTH));
  return q ? q.split(" ") : [];
}

/**
 * Every word must appear somewhere in the purchase (in any order), so
 * "amazon shoes" finds the shoes bought on Amazon. Order numbers also match
 * without their dashes or spaces ("4031234" finds "403-1234").
 */
export function matchesSearch(p: SearchablePurchase, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const text = normalizeSearch(
    [p.storeName, ...p.itemNames, p.externalOrderId ?? ""].join(" "),
  );
  const compactOrderId = p.externalOrderId
    ? normalizeSearch(p.externalOrderId).replace(/[^a-z0-9]/g, "")
    : "";
  return terms.every(
    (t) =>
      text.includes(t) ||
      (compactOrderId !== "" &&
        t.replace(/[^a-z0-9]/g, "").length > 0 &&
        compactOrderId.includes(t.replace(/[^a-z0-9]/g, ""))),
  );
}

export function searchPurchases<T extends SearchablePurchase>(
  purchases: T[],
  query: string | null | undefined,
): T[] {
  const terms = searchTerms(query);
  return purchases.filter((p) => matchesSearch(p, terms));
}
