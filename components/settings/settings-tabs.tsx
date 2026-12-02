"use client";

import {
  BellIcon,
  InboxIcon,
  SlidersHorizontalIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { pushStatusStore } from "@/components/pwa/push-settings";
import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  "general",
  "email",
  "notifications",
  "account",
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

const META: Record<
  SettingsTab,
  { label: string; short: string; icon: LucideIcon }
> = {
  general: { label: "General", short: "General", icon: SlidersHorizontalIcon },
  email: { label: "Email import", short: "Email", icon: InboxIcon },
  notifications: {
    label: "Notifications",
    short: "Notifications",
    icon: BellIcon,
  },
  account: { label: "Account", short: "Account", icon: UserIcon },
};

function parseTab(value: string | null): SettingsTab {
  return SETTINGS_TABS.includes(value as SettingsTab)
    ? (value as SettingsTab)
    : "general";
}

/**
 * Settings split into four tabs. Every panel is rendered once on the server;
 * switching only changes `?tab=` (history.pushState, so nothing is fetched
 * again) and which panel is shown. Back/forward and deep links work.
 */
export function SettingsTabs({
  panels,
}: {
  panels: Record<SettingsTab, ReactNode>;
}) {
  const searchParams = useSearchParams();
  const active = parseTab(searchParams.get("tab"));
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement>>>({});
  const push = useSyncExternalStore(
    pushStatusStore.subscribe,
    pushStatusStore.get,
    () => "checking" as const,
  );

  // Keep the active tab in view when the bar scrolls (phones).
  useEffect(() => {
    tabRefs.current[active]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [active]);

  const select = (tab: SettingsTab, focus = false) => {
    if (tab !== active) {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", tab);
      window.history.pushState(null, "", url);
    }
    if (focus) tabRefs.current[tab]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = SETTINGS_TABS.indexOf(active);
    const n = SETTINGS_TABS.length;
    const next =
      e.key === "ArrowRight"
        ? SETTINGS_TABS[(i + 1) % n]
        : e.key === "ArrowLeft"
          ? SETTINGS_TABS[(i - 1 + n) % n]
          : e.key === "Home"
            ? SETTINGS_TABS[0]
            : e.key === "End"
              ? SETTINGS_TABS[n - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    select(next, true);
  };

  return (
    <div className="grid gap-6">
      <div
        role="tablist"
        aria-label="Settings sections"
        className="-mx-4 flex [scrollbar-width:none] overflow-x-auto border-b px-4 sm:mx-0 sm:px-0"
      >
        {SETTINGS_TABS.map((tab) => {
          const { label, short, icon: Icon } = META[tab];
          const selected = tab === active;
          const dot = tab === "notifications" && push === "off";
          return (
            <button
              key={tab}
              ref={(el) => {
                if (el) tabRefs.current[tab] = el;
              }}
              type="button"
              role="tab"
              id={`settings-tab-${tab}`}
              aria-selected={selected}
              aria-controls={`settings-panel-${tab}`}
              tabIndex={selected ? 0 : -1}
              data-testid={`settings-tab-${tab}`}
              onClick={() => select(tab)}
              onKeyDown={onKeyDown}
              className={cn(
                "-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none first:pl-0 focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-4",
                selected
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="hidden size-4 sm:block" />
              <span className="sm:hidden">{short}</span>
              <span className="hidden sm:inline">{label}</span>
              {dot ? (
                <span
                  className="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400"
                  aria-label="Notifications are off on this device"
                  role="img"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {SETTINGS_TABS.map((tab) => (
        <div
          key={tab}
          role="tabpanel"
          id={`settings-panel-${tab}`}
          aria-labelledby={`settings-tab-${tab}`}
          hidden={tab !== active}
          data-testid={`settings-panel-${tab}`}
          className={tab === active ? "grid gap-6" : "hidden"}
        >
          {panels[tab]}
        </div>
      ))}
    </div>
  );
}
