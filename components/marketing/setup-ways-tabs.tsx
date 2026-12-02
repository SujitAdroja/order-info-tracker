"use client";

import { FilterIcon, MailIcon, MailsIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { TabsView } from "@/components/tabs-view";

type Way = "gmail" | "filter" | "other";

/** Landing: the ways to get orders in, one tab each (no URL change). */
export function SetupWaysTabs({ panels }: { panels: Record<Way, ReactNode> }) {
  const [active, setActive] = useState<Way>("gmail");
  return (
    <TabsView<Way>
      label="Ways to get your orders in"
      idPrefix="landing-setup"
      active={active}
      onSelect={setActive}
      panels={panels}
      className="mt-8"
      tabs={[
        { id: "gmail", label: "Connect Gmail", short: "Gmail", icon: MailIcon },
        {
          id: "filter",
          label: "Gmail filter",
          short: "Filter",
          icon: FilterIcon,
        },
        {
          id: "other",
          label: "Other email apps",
          short: "Other apps",
          icon: MailsIcon,
        },
      ]}
    />
  );
}
