export type StoreForMatching = {
  id: string;
  slug: string;
  name: string;
  country: string | null;
  senderDomains: string[];
};

/**
 * Section 6.2 step 4: match the original sender's domain against
 * `stores.sender_domains`, including subdomains (marketplace.amazon.in →
 * amazon.in) but never partial labels (notamazon.in ≠ amazon.in).
 * The most specific (longest) matching domain wins.
 */
export function matchStore<T extends StoreForMatching>(
  fromDomain: string | null,
  stores: T[],
): T | null {
  if (!fromDomain) return null;
  const domain = fromDomain.toLowerCase().replace(/\.$/, "");
  let best: { store: T; length: number } | null = null;
  for (const store of stores) {
    for (const d of store.senderDomains) {
      const candidate = d.toLowerCase();
      if (domain === candidate || domain.endsWith(`.${candidate}`)) {
        if (!best || candidate.length > best.length) {
          best = { store, length: candidate.length };
        }
      }
    }
  }
  return best?.store ?? null;
}

/** Country → default currency (EC-ING-12: never convert, only default). */
export const COUNTRY_CURRENCY: Record<string, string> = {
  IN: "INR",
  US: "USD",
  GB: "GBP",
  AE: "AED",
  SG: "SGD",
};

/** "Urbano Fashion", "urbanofashion.com", "www.UrbanoFashion.in" → "urbanofashion". */
function storeKey(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/^www\./, "")
    .replace(/(?:\.(?:com|co|in|net|org|store|shop|uk|ae|sg))+$/, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Whether a saved purchase is from the store that sent an email, allowing
 * for the name being written differently. The whole name must agree with the
 * email's store name or its sender's domain ("Urbano" ≠ "Urbano Fashion").
 */
export function isSameStore(
  purchase: { storeId: string | null; storeName: string },
  email: {
    store: { id: string; name: string } | null;
    storeName: string;
    fromDomain: string | null;
  },
): boolean {
  // Two stores we know: their ids decide.
  if (purchase.storeId && email.store)
    return purchase.storeId === email.store.id;
  const key = storeKey(purchase.storeName);
  if (key.length < 3) return false;
  if (key === storeKey(email.store?.name ?? email.storeName)) return true;
  // The domain's own name: the last label before the ending, so
  // "mail.urbanofashion.com" counts and "urbano.shopmail.com" doesn't.
  const labels = (email.fromDomain ?? "")
    .toLowerCase()
    .replace(/(?:\.(?:com|co|in|net|org|store|shop|uk|ae|sg))+$/, "")
    .split(".");
  return key === storeKey(labels[labels.length - 1]);
}
