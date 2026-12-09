import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection as requestTime } from "next/server";
import { Suspense } from "react";
import { DisconnectGmailButton } from "@/components/settings/disconnect-gmail-button";
import { GmailImport } from "@/components/settings/gmail-import";
import { GmailSync } from "@/components/settings/gmail-sync";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getConnection } from "@/lib/email-connections/connections";
import { importRange, latestImport } from "@/lib/email-connections/import";
import { syncView } from "@/lib/email-connections/sync";
import { gmailImportEnabled } from "@/lib/env";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Connected email" };

const CONNECT_URL = "/api/email-connections/gmail/connect";

/** What `?gmail=` (set by the OAuth callback) means, in plain words. */
const RESULT: Record<string, { text: string; ok: boolean }> = {
  connected: { text: "Gmail connected.", ok: true },
  denied: {
    text: "Gmail wasn't connected: access wasn't allowed on Google's page.",
    ok: false,
  },
  scope_missing: {
    text: "Gmail wasn't connected: the permission to read email was unticked on Google's page. Try again and leave it ticked.",
    ok: false,
  },
  other_account: {
    text: "Only one Gmail account can be connected. Disconnect the current one first, then connect the other.",
    ok: false,
  },
  already_connected: {
    text: "A Gmail account is already connected. Disconnect it first to connect another.",
    ok: false,
  },
  state_error: {
    text: "That sign-in link expired or didn't match. Please try connecting again.",
    ok: false,
  },
  error: {
    text: "Something went wrong while connecting Gmail. Please try again.",
    ok: false,
  },
};

export default function ConnectedEmailPage({
  searchParams,
}: PageProps<"/settings/email">) {
  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <Link
          href="/settings"
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          ← Settings
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          Connected email
        </h1>
      </div>
      <Suspense
        fallback={
          <div
            aria-busy="true"
            className="h-64 animate-pulse rounded-xl bg-muted"
          />
        }
      >
        <Content searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Content({
  searchParams,
}: {
  searchParams: PageProps<"/settings/email">["searchParams"];
}) {
  // Checked at request time, not during the build (which has no settings).
  await requestTime();
  if (!gmailImportEnabled()) notFound();
  const [{ gmail }, user] = await Promise.all([searchParams, getCurrentUser()]);
  const [connection, lastImport, sync] = await Promise.all([
    getConnection(user.id),
    latestImport(user.id),
    syncView(user.id),
  ]);
  const range = importRange("6_months", user.timezone);
  const result = typeof gmail === "string" ? RESULT[gmail] : undefined;

  return (
    <>
      {result ? (
        <p
          role={result.ok ? "status" : "alert"}
          data-testid="gmail-result"
          className={
            result.ok
              ? "rounded-lg border border-emerald-600/30 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-100"
              : "rounded-lg border border-amber-600/30 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100"
          }
        >
          {result.text}
        </p>
      ) : null}

      {connection ? (
        <Card data-testid="gmail-connection">
          <CardHeader>
            <CardTitle>Gmail</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <dl className="grid gap-2 sm:grid-cols-[10rem_1fr]">
              <dt className="text-muted-foreground">Account</dt>
              <dd className="break-all" data-testid="gmail-address">
                {connection.emailAddress}
              </dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd data-testid="gmail-status">
                {connection.status === "connected"
                  ? "Connected"
                  : "Access ended: reconnect to keep importing"}
              </dd>
              <dt className="text-muted-foreground">Connected since</dt>
              <dd>
                {connection.createdAt.toLocaleDateString("en-IN", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  timeZone: user.timezone,
                })}
              </dd>
            </dl>
            {connection.status !== "connected" ? (
              <p className="text-muted-foreground">
                Google no longer lets KeepTrack read this mailbox (access was
                removed, or it expired). Reconnect the same account to carry on.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {connection.status !== "connected" ? (
                <a href={CONNECT_URL} className={buttonVariants()}>
                  Reconnect Gmail
                </a>
              ) : null}
              <DisconnectGmailButton address={connection.emailAddress} />
            </div>
          </CardContent>
        </Card>
      ) : (
        <ConnectExplainer />
      )}

      {connection?.status === "connected" || (connection && lastImport) ? (
        <Card data-testid="gmail-import">
          <CardHeader>
            <CardTitle>Import past orders</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            {connection.status === "connected" ? (
              <GmailImport
                initial={lastImport}
                sixMonthsFrom={range.dateFrom!}
                today={range.dateTo}
              />
            ) : (
              <p className="text-muted-foreground">
                Reconnect Gmail to import again.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {connection?.status === "connected" && sync ? (
        <Card>
          <CardHeader>
            <CardTitle>New emails</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <GmailSync initial={sync} timeZone={user.timezone} />
          </CardContent>
        </Card>
      ) : null}

      <p className="text-sm text-muted-foreground">
        Forwarding emails to your KeepTrack address keeps working whether or not
        Gmail is connected.
      </p>
    </>
  );
}

function ConnectExplainer() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Import orders from Gmail (optional)</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <p>
          Connect Gmail to bring in order, shipping, return and refund emails
          you already have, without forwarding them one by one.
        </p>
        <ul className="grid list-disc gap-2 pl-5 text-muted-foreground">
          <li>
            Google will ask you to allow <strong>read-only</strong> access to
            Gmail. Google only offers this for the whole mailbox, not just order
            emails, so KeepTrack limits itself: it searches for order emails
            from shops and reads only those.
          </li>
          <li>
            KeepTrack never sends, deletes or changes anything in your Gmail,
            and never asks for your Google password.
          </li>
          <li>
            Each email is read once to update your orders and then deleted from
            KeepTrack within 24 hours. Emails we can&apos;t place go to Review.
          </li>
          <li>
            Nothing is imported until you choose a period and confirm. Checking
            for new emails later is a separate switch, off unless you turn it
            on.
          </li>
          <li>
            Disconnect any time. Orders already imported stay; you can delete
            them or your whole account in Settings.
          </li>
        </ul>
        <a
          href={CONNECT_URL}
          className={buttonVariants({ className: "justify-self-start" })}
          data-testid="connect-gmail"
        >
          Connect Gmail
        </a>
      </CardContent>
    </Card>
  );
}
