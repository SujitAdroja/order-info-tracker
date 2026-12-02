import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CopyButton } from "@/components/copy-button";
import {
  ForwardingAddressCard,
  ForwardingAddressSkeleton,
} from "@/components/forwarding-address-card";
import { GmailCode } from "@/components/onboarding/gmail-code";
import { OnboardingTabs } from "@/components/onboarding/onboarding-tabs";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { getConnection } from "@/lib/email-connections/connections";
import { gmailImportEnabled } from "@/lib/env";
import { users } from "@/lib/db/schema";
import { GMAIL_FILTER } from "@/lib/gmail-filter";
import { pendingGmailConfirmation } from "@/lib/ingest/gmail-verification";
import { getCurrentUser } from "@/lib/session";
import { ensureForwardingAddress } from "@/lib/users";

export const metadata: Metadata = { title: "Get your orders in" };

export default function OnboardingPage() {
  return (
    <div className="grid gap-8">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          Get your orders into KeepTrack
        </h1>
        <p className="text-sm text-muted-foreground">
          Pick whichever way suits you. You can use more than one.
        </p>
      </div>

      <Suspense
        fallback={
          <div aria-busy="true" className="grid gap-6">
            <div className="h-11 border-b" />
            <ForwardingAddressSkeleton />
          </div>
        }
      >
        <SetupTabs />
      </Suspense>

      <section aria-labelledby="reminders" className="grid gap-3 border-t pt-6">
        <h2 id="reminders" className="font-medium">
          Get reminders on your phone
        </h2>
        <InstallPrompt />
        <p className="text-sm text-muted-foreground">
          Then turn on notifications in{" "}
          <Link
            href="/settings?tab=notifications"
            className="underline underline-offset-4"
          >
            Settings
          </Link>
          . Until you do, we email your reminders.
        </p>
      </section>
    </div>
  );
}

async function SetupTabs() {
  const user = await getCurrentUser();
  const gmailEnabled = gmailImportEnabled();
  const [address, gmail, confirmation] = await Promise.all([
    ensureForwardingAddress(user.id),
    gmailEnabled ? getConnection(user.id) : null,
    gmailConfirmation(user.id),
  ]);
  const confirmationWaiting =
    !confirmation.verified &&
    Boolean(confirmation.code || confirmation.confirmUrl);

  const gmailPanel = (
    <Card data-testid="setup-gmail">
      <CardHeader>
        <CardTitle>Import orders from Gmail</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {gmail ? (
          <p>
            {gmail.status === "connected"
              ? `Gmail connected: ${gmail.emailAddress}. Import past orders and turn on automatic checks on the Connected email page.`
              : `Gmail access ended for ${gmail.emailAddress}. Reconnect it on the Connected email page to keep importing.`}
          </p>
        ) : (
          <>
            <p>
              The quickest way to bring in orders you already have. KeepTrack
              asks Google for <strong>read-only</strong> access, searches only
              for order, shipping, return and refund emails, and never sends,
              deletes or changes anything.
            </p>
            <p className="text-muted-foreground">
              Nothing is imported until you choose a period and confirm. You can
              disconnect any time.
            </p>
          </>
        )}
        {gmail ? (
          <Link
            href="/settings/email"
            className={buttonVariants({ className: "justify-self-start" })}
          >
            Manage connected email
          </Link>
        ) : (
          // A full page load: this route redirects to Google.
          <a
            href="/api/email-connections/gmail/connect"
            className={buttonVariants({ className: "justify-self-start" })}
            data-testid="setup-connect-gmail"
          >
            Connect Gmail
          </a>
        )}
      </CardContent>
    </Card>
  );

  const forwardPanel = (
    <>
      <p className="text-sm text-muted-foreground">
        Prefer not to connect Gmail? Forward any order, shipping, return or
        refund email to your private address. Works from any email app.
      </p>
      <ForwardingAddressCard address={address} />
    </>
  );

  const autoForwardPanel = (
    <section aria-labelledby="gmail-filter" className="grid gap-4">
      <div className="grid gap-1">
        <h2 id="gmail-filter" className="font-medium">
          Let Gmail forward new order emails for you
        </h2>
        <p className="text-sm text-muted-foreground">
          A filter you control sends only order emails to your KeepTrack
          address. KeepTrack never sees the rest of your inbox.
        </p>
      </div>
      <ol className="grid list-decimal gap-3 pl-5 text-sm">
        <li>
          In Gmail on a computer, open{" "}
          <strong>Settings → See all settings → Forwarding and POP/IMAP</strong>
          .
        </li>
        <li>
          Click <strong>Add a forwarding address</strong> and paste your
          KeepTrack address:
          <div className="mt-3 grid gap-2 rounded-lg border bg-muted/40 p-3">
            <code className="font-mono text-xs break-all">{address}</code>
            <CopyButton value={address} label="Copy address" />
          </div>
        </li>
        <li>
          Gmail sends us a confirmation email. It shows up below within a few
          seconds. Tap <strong>Confirm forwarding in Gmail</strong> (or, if you
          see a code, type it into Gmail and click Verify):
          <div className="mt-3">
            <GmailCode initial={confirmation} />
          </div>
        </li>
        <li>
          Leave Gmail&apos;s <strong>Forwarding</strong> setting on{" "}
          <strong>Disable forwarding</strong>. &ldquo;Forward a copy of incoming
          mail&rdquo; would send us every email you get; the filter below sends
          only your orders.
        </li>
        <li>
          Create a filter: click <strong>Show search options</strong> at the end
          of Gmail&apos;s search box, paste this into{" "}
          <strong>Has the words</strong>, click <strong>Create filter</strong>,
          then tick <strong>Forward it to</strong> and pick your KeepTrack
          address:
          <div className="mt-3 grid gap-2 rounded-lg border bg-muted/40 p-3">
            <code className="font-mono text-xs break-all">{GMAIL_FILTER}</code>
            <CopyButton value={GMAIL_FILTER} label="Copy filter" />
          </div>
        </li>
      </ol>
      <p className="text-xs text-muted-foreground">
        Gmail only forwards new emails. For older ones, connect Gmail or forward
        them by hand.
      </p>
    </section>
  );

  const manualPanel = (
    <Card>
      <CardHeader>
        <CardTitle>Add a purchase yourself</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <p className="text-muted-foreground">
          Type in what you bought, or upload a screenshot or invoice PDF and
          we&apos;ll fill in the details. With the app installed on Android, you
          can also share a screenshot to KeepTrack from any app.
        </p>
        <Link
          href="/add"
          className={buttonVariants({
            variant: "outline",
            className: "justify-self-start",
          })}
        >
          Add a purchase
        </Link>
      </CardContent>
    </Card>
  );

  return (
    <OnboardingTabs
      gmailEnabled={gmailEnabled}
      confirmationWaiting={confirmationWaiting}
      panels={{
        gmail: gmailPanel,
        forward: forwardPanel,
        "auto-forward": autoForwardPanel,
        manual: manualPanel,
      }}
    />
  );
}

/** Gmail auto-forward: the pending confirmation (code or link), if any. */
async function gmailConfirmation(userId: string) {
  const row = await getDb().query.users.findFirst({
    where: eq(users.id, userId),
    columns: {
      pendingGmailCode: true,
      pendingGmailCodeExpiresAt: true,
      gmailForwardingVerified: true,
    },
  });
  const live =
    row?.pendingGmailCode &&
    row.pendingGmailCodeExpiresAt &&
    row.pendingGmailCodeExpiresAt > new Date();
  return {
    ...pendingGmailConfirmation(live ? row!.pendingGmailCode : null),
    verified: row?.gmailForwardingVerified ?? false,
  };
}
