import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const page = (path: string, priority: number) => ({
    url: new URL(path, base).toString(),
    changeFrequency: "monthly" as const,
    priority,
  });
  return [page("/", 1), page("/privacy", 0.3), page("/terms", 0.3)];
}
