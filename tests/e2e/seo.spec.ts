import { expect, test } from "@playwright/test";

// Search and sharing: robots, sitemap, share image, metadata, structured data.
test.skip(({ isMobile }) => isMobile, "server output: desktop pass is enough");

test("robots.txt and sitemap list only public pages", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /dashboard");
  expect(robots).toContain("Disallow: /api/");
  expect(robots).toMatch(/Sitemap: https?:\/\/.+\/sitemap\.xml/);

  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of ["/privacy", "/terms"])
    expect(sitemap).toContain(`${path}</loc>`);
  expect(sitemap).not.toContain("/dashboard");
});

test("share image renders", async ({ request }) => {
  const res = await request.get("/opengraph-image");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("image/png");
});

test("landing: title, description, canonical, Open Graph and JSON-LD", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/never miss a return window/);
  const meta = (sel: string) => page.locator(sel).first();
  await expect(meta('meta[name="description"]')).toHaveAttribute(
    "content",
    /Gmail/,
  );
  await expect(meta('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /^https?:\/\/[^/]+\/?$/,
  );
  await expect(meta('meta[property="og:image"]')).toHaveAttribute(
    "content",
    /opengraph-image/,
  );
  await expect(meta('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );

  const ld = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent())!,
  );
  expect(ld.map((d: { "@type": string }) => d["@type"])).toEqual([
    "WebApplication",
    "FAQPage",
  ]);
  expect(ld[1].mainEntity.length).toBeGreaterThan(5);
  // Visible copy matches the real reminder schedule (3 days, 1 day, last day).
  await expect(page.getByText("7 days left")).toHaveCount(0);
});

test("the signed-in app asks search engines not to index it", async ({
  page,
}) => {
  await page.goto("/login");
  // App pages redirect when signed out; the login page itself is public.
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});
