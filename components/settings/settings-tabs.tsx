"use client";

import {
  BellIcon,
  InboxIcon,
  SlidersHorizontalIcon,
  UserIcon,
} from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { pushStatusStore } from "@/components/pwa/push-settings";
import { UrlTabs } from "@/components/url-tabs";

type SettingsTab = "general" | "email" | "notifications" | "account";

/** Settings in four tabs (`/settings?tab=…`, General by default). */
export function SettingsTabs({
  panels,
}: {
  panels: Record<SettingsTab, ReactNode>;
}) {
  const push = useSyncExternalStore(
    pushStatusStore.subscribe,
    pushStatusStore.get,
    () => "checking" as const,
  );
  return (
    <UrlTabs<SettingsTab>
      label="Settings sections"
      testIdPrefix="settings"
      defaultTab="general"
      panels={panels}
      tabs={[
        { id: "general", label: "General", icon: SlidersHorizontalIcon },
        { id: "email", label: "Email import", short: "Email", icon: InboxIcon },
        {
          id: "notifications",
          label: "Notifications",
          icon: BellIcon,
          dot: push === "off" ? "Notifications are off on this device" : null,
        },
        { id: "account", label: "Account", icon: UserIcon },
      ]}
    />
  );
}
