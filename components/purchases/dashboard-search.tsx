"use client";

import { LoaderCircleIcon, SearchIcon, XIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { MAX_QUERY_LENGTH } from "@/lib/purchases/search";

/**
 * Search box above the dashboard lists. Results update as you type (the
 * query lives in `?q=`, so it survives a refresh and the back button). It's a
 * plain GET form underneath, so Enter works before the page has loaded. "/"
 * focuses it from anywhere on the page; Escape clears it.
 */
export function DashboardSearch() {
  const router = useRouter();
  const params = useSearchParams();
  const urlQuery = params.get("q") ?? "";
  const [value, setValue] = useState(urlQuery);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The last query we put in the URL: a different one came from elsewhere
  // (a tab link, back/forward) and replaces what's in the box.
  const pushed = useRef(urlQuery);

  useEffect(() => {
    if (urlQuery !== pushed.current) {
      pushed.current = urlQuery;
      setValue(urlQuery);
    }
  }, [urlQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  const go = (next: string) => {
    clearTimeout(timer.current);
    const q = next.trim();
    if (q === pushed.current) return;
    pushed.current = q;
    const url = new URLSearchParams(params);
    if (q) url.set("q", q);
    else url.delete("q");
    url.delete("deleted");
    const qs = url.toString();
    startTransition(() =>
      router.replace(qs ? `/dashboard?${qs}` : "/dashboard", { scroll: false }),
    );
  };

  const onChange = (next: string) => {
    setValue(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => go(next), 250);
  };

  const clear = () => {
    setValue("");
    go("");
    input.current?.focus();
  };

  return (
    <form
      role="search"
      action="/dashboard"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
      className="relative"
    >
      <label htmlFor="dashboard-search" className="sr-only">
        Search orders and returns
      </label>
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <input
        ref={input}
        id="dashboard-search"
        data-testid="dashboard-search"
        type="search"
        name="q"
        value={value}
        maxLength={MAX_QUERY_LENGTH}
        autoComplete="off"
        enterKeyHint="search"
        placeholder="Search by store, item or order number"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.preventDefault();
            clear();
          }
        }}
        className="h-10 w-full rounded-lg border bg-background pr-10 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
      />
      <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center">
        {pending ? (
          <LoaderCircleIcon
            aria-hidden
            className="mr-1.5 size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        ) : value ? (
          <button
            type="button"
            onClick={clear}
            aria-label="Clear search"
            className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <XIcon aria-hidden className="size-4" />
          </button>
        ) : (
          <kbd
            aria-hidden
            className="mr-1.5 hidden rounded border px-1.5 text-xs text-muted-foreground sm:block"
          >
            /
          </kbd>
        )}
      </div>
    </form>
  );
}
