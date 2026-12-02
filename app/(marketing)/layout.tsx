import type { Viewport } from "next";
import type { ReactNode } from "react";

/** The browser bar matches the public site's own dark colour. */
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#14665a" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1719" },
  ],
};

/**
 * Public pages (landing, privacy, terms) keep the original blue-teal dark
 * palette (`.brand-theme` in globals.css); the signed-in app is neutral.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="brand-theme flex flex-1 flex-col bg-background text-foreground">
      {children}
    </div>
  );
}
