/**
 * Public facts about the site, for metadata, the sitemap and structured
 * data. The base URL follows AUTH_URL (the app's own address), so moving to
 * an own domain later needs no code change.
 */
export const SITE = {
  name: "KeepTrack",
  title: "KeepTrack: track online orders and never miss a return window",
  description:
    "KeepTrack follows your online orders until they're delivered and reminds you before the return window closes. Import orders from Gmail, forward emails or share a screenshot. Free.",
} as const;

export function siteUrl(): URL {
  const explicit = process.env.AUTH_URL;
  if (explicit) return new URL(explicit);
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (vercel) return new URL(`https://${vercel}`);
  return new URL("http://localhost:3000");
}
