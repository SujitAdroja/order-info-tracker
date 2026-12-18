import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

/** Public pages are open to search engines; the signed-in app and APIs aren't. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/privacy", "/terms"],
      disallow: [
        "/api/",
        "/dashboard",
        "/analytics",
        "/add",
        "/purchases",
        "/settings",
        "/onboarding",
        "/review",
        "/dev",
        "/share-target",
        "/login/",
      ],
    },
    sitemap: new URL("/sitemap.xml", siteUrl()).toString(),
  };
}
