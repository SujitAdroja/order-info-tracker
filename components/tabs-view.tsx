"use client";

import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TabItem<Id extends string> = {
  id: Id;
  label: string;
  /** Shorter label on phones (defaults to `label`). */
  short?: string;
  icon: LucideIcon;
  /** Amber dot after the label; the text is its accessible name. */
  dot?: string | null;
};

/**
 * Underline tabs (ARIA tabs pattern): the parent owns which tab is active.
 * Every panel stays in the page; inactive ones are hidden. Left/Right/Home/End
 * move between tabs. Used by Settings, setup and the landing page.
 */
export function TabsView<Id extends string>({
  label,
  tabs,
  panels,
  active,
  onSelect,
  idPrefix,
  className,
}: {
  /** Accessible name of the tab list. */
  label: string;
  tabs: TabItem<Id>[];
  panels: Record<Id, ReactNode>;
  active: Id;
  onSelect: (id: Id) => void;
  /** Prefix for element ids and test ids. */
  idPrefix: string;
  className?: string;
}) {
  const ids = tabs.map((t) => t.id);
  const tabRefs = useRef<Partial<Record<Id, HTMLButtonElement>>>({});
  const focusNext = useRef(false);

  useEffect(() => {
    const el = tabRefs.current[active];
    if (focusNext.current) {
      focusNext.current = false;
      el?.focus();
    }
    // Keep the active tab in view when the bar scrolls (phones), without
    // moving the page itself.
    const bar = el?.parentElement;
    if (el && bar && bar.scrollWidth > bar.clientWidth) {
      bar.scrollTo({
        left: el.offsetLeft - bar.clientWidth / 2 + el.clientWidth / 2,
        behavior: "smooth",
      });
    }
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = ids.indexOf(active);
    const n = ids.length;
    const next =
      e.key === "ArrowRight"
        ? ids[(i + 1) % n]
        : e.key === "ArrowLeft"
          ? ids[(i - 1 + n) % n]
          : e.key === "Home"
            ? ids[0]
            : e.key === "End"
              ? ids[n - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    focusNext.current = true;
    onSelect(next);
  };

  return (
    <div className={cn("grid gap-6", className)}>
      <div
        role="tablist"
        aria-label={label}
        className="relative -mx-5 flex [scrollbar-width:none] overflow-x-auto border-b px-5 sm:mx-0 sm:px-0"
      >
        {tabs.map(({ id, label: text, short, icon: Icon, dot }) => {
          const selected = id === active;
          return (
            <button
              key={id}
              ref={(el) => {
                if (el) tabRefs.current[id] = el;
              }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${id}`}
              aria-selected={selected}
              aria-controls={`${idPrefix}-panel-${id}`}
              tabIndex={selected ? 0 : -1}
              data-testid={`${idPrefix}-tab-${id}`}
              onClick={() => onSelect(id)}
              onKeyDown={onKeyDown}
              className={cn(
                "-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none first:pl-0 focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-4",
                selected
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="hidden size-4 sm:block" />
              <span className="sm:hidden">{short ?? text}</span>
              <span className="hidden sm:inline">{text}</span>
              {dot ? (
                <span
                  role="img"
                  aria-label={dot}
                  className="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {tabs.map(({ id }) => (
        <div
          key={id}
          role="tabpanel"
          id={`${idPrefix}-panel-${id}`}
          aria-labelledby={`${idPrefix}-tab-${id}`}
          hidden={id !== active}
          data-testid={`${idPrefix}-panel-${id}`}
          className={id === active ? "grid gap-6" : "hidden"}
        >
          {panels[id]}
        </div>
      ))}
    </div>
  );
}
