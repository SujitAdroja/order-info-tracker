"use client";

import { ForwardIcon, MailIcon, PenLineIcon, RepeatIcon } from "lucide-react";
import type { ReactNode } from "react";
import { UrlTabs, type UrlTab } from "@/components/url-tabs";

type SetupTab = "gmail" | "forward" | "auto-forward" | "manual";

/**
 * Setup: the ways to get orders in, one tab each (`/onboarding?tab=…`).
 * Connect Gmail leads when it's available, otherwise Forward emails.
 */
export function OnboardingTabs({
  panels,
  gmailEnabled,
  confirmationWaiting,
}: {
  panels: Record<SetupTab, ReactNode>;
  gmailEnabled: boolean;
  /** Gmail's auto-forward confirmation arrived and needs the user. */
  confirmationWaiting: boolean;
}) {
  const tabs: UrlTab<SetupTab>[] = [
    ...(gmailEnabled
      ? [
          {
            id: "gmail" as const,
            label: "Connect Gmail",
            short: "Gmail",
            icon: MailIcon,
          },
        ]
      : []),
    {
      id: "forward",
      label: "Forward emails",
      short: "Forward",
      icon: ForwardIcon,
    },
    {
      id: "auto-forward",
      label: "Auto-forward",
      icon: RepeatIcon,
      dot: confirmationWaiting ? "Gmail's confirmation is waiting" : null,
    },
    {
      id: "manual",
      label: "Add by hand",
      short: "By hand",
      icon: PenLineIcon,
    },
  ];
  return (
    <UrlTabs<SetupTab>
      label="Ways to add orders"
      testIdPrefix="setup"
      defaultTab={gmailEnabled ? "gmail" : "forward"}
      tabs={tabs}
      panels={panels}
    />
  );
}
