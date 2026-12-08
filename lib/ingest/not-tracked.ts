/**
 * Senders whose emails are never product orders to track (owner decision,
 * 8 Dec 2026): KeepTrack tracks physical products you can return, get
 * refunded or claim warranty on. Travel, tickets, rides, food delivery and
 * newsletters have order numbers and amounts, so the rules and the AI can
 * mistake them for orders; their emails are ignored before either runs.
 *
 * Matches the domain and its subdomains (mail.redbus.in → redbus.in).
 * Groceries and quick commerce (Blinkit, Zepto, Instamart) stay tracked:
 * they are products.
 */
export const NOT_TRACKED_DOMAINS: readonly string[] = [
  // Bus and train tickets
  "redbus.in",
  "redbus.com",
  "abhibus.com",
  "irctc.co.in",
  // Travel and hotels
  "makemytrip.com",
  "goibibo.com",
  "yatra.com",
  "cleartrip.com",
  "ixigo.com",
  "easemytrip.com",
  "booking.com",
  "agoda.com",
  "airbnb.com",
  "oyorooms.com",
  // Airlines
  "goindigo.in",
  "airindia.com",
  "airindiaexpress.com",
  "akasaair.com",
  "spicejet.com",
  // Movies and events
  "bookmyshow.com",
  "district.in",
  // Rides
  "uber.com",
  "olacabs.com",
  "rapido.bike",
  // Food delivery
  "swiggy.in",
  "swiggy.com",
  "zomato.com",
  // Newsletters and social (never orders; "shipped" in a headline fooled the rules)
  "medium.com",
  "substack.com",
  "linkedin.com",
  "quora.com",
];

export function isNotTrackedSender(domain: string | null | undefined): boolean {
  if (!domain) return false;
  const d = domain.trim().toLowerCase().replace(/\.$/, "");
  return NOT_TRACKED_DOMAINS.some((t) => d === t || d.endsWith(`.${t}`));
}
