"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { TabsView, type TabItem } from "@/components/tabs-view";

export type UrlTab<Id extends string> = TabItem<Id>;

/**
 * Tabs kept in the URL (`?tab=`). Every panel is rendered once on the
 * server; switching only updates the URL (history.pushState, so nothing is
 * fetched again) and which panel shows. Deep links and back/forward work.
 */
export function UrlTabs<Id extends string>({
  label,
  tabs,
  panels,
  defaultTab,
  testIdPrefix,
}: {
  /** Accessible name of the tab list. */
  label: string;
  tabs: UrlTab<Id>[];
  panels: Record<Id, ReactNode>;
  defaultTab: Id;
  testIdPrefix: string;
}) {
  const requested = useSearchParams().get("tab");
  const active = tabs.some((t) => t.id === requested)
    ? (requested as Id)
    : defaultTab;

  const select = (id: Id) => {
    if (id === active) return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    window.history.pushState(null, "", url);
  };

  return (
    <TabsView<Id>
      label={label}
      idPrefix={testIdPrefix}
      tabs={tabs}
      panels={panels}
      active={active}
      onSelect={select}
    />
  );
}
