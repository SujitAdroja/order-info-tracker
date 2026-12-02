import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import {
  ForwardingAddressCard,
  ForwardingAddressSkeleton,
} from "@/components/forwarding-address-card";
import { InstallPrompt } from "@/components/pwa/install-prompt";
import { PushSettings } from "@/components/pwa/push-settings";
import { LogoutButton } from "@/components/settings/logout-button";
import { RegenerateAddressButton } from "@/components/settings/regenerate-address-button";
import { YourData } from "@/components/settings/your-data";
import { ReminderSettingsForm } from "@/components/settings/reminder-settings-form";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { ThemeSwitch } from "@/components/theme-switch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getConnection } from "@/lib/email-connections/connections";
import { env, gmailImportEnabled } from "@/lib/env";
import { getCurrentUser } from "@/lib/session";
import { ensureForwardingAddress } from "@/lib/users";

export const metadata: Metadata = { title: "Settings" };

/**
 * The timezone choices, built on the server only. Node and browsers ship
 * different lists (e.g. Node may say Asia/Calcutta where Chrome says
 * Asia/Kolkata); computing it in the form made server and browser disagree.
 */
function timeZoneOptions(current: string): string[] {
  const all =
    typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : [];
  return all.includes(current) ? all : [current, ...all];
}

export default function SettingsPage() {
  return (
    <div className="grid gap-6">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">
            Manage how KeepTrack imports your orders, reminds you, and handles
            your data.
          </p>
        </div>
        <LogoutButton className="shrink-0" />
      </div>
      <Suspense
        fallback={
          <div aria-busy="true" className="grid gap-6">
            <div className="h-11 border-b" />
            <ForwardingAddressSkeleton />
          </div>
        }
      >
        <SettingsContent />
      </Suspense>
    </div>
  );
}

async function SettingsContent() {
  const user = await getCurrentUser();
  const address = await ensureForwardingAddress(user.id);
  const gmail = gmailImportEnabled() ? await getConnection(user.id) : null;

  const general = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <p className="text-muted-foreground">
            System follows your phone or computer&apos;s setting.
          </p>
          <ThemeSwitch
            labels
            className="w-full sm:w-auto sm:justify-self-start"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Install the app</CardTitle>
        </CardHeader>
        <CardContent>
          <InstallPrompt />
        </CardContent>
      </Card>
    </>
  );

  const email = (
    <>
      <ForwardingAddressCard
        address={address}
        footer={<RegenerateAddressButton />}
      />

      {gmailImportEnabled() ? (
        <Card data-testid="connected-email-card">
          <CardHeader>
            <CardTitle>Connected email</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="text-muted-foreground">
              {gmail
                ? gmail.status === "connected"
                  ? `Gmail connected: ${gmail.emailAddress}`
                  : `Gmail access ended for ${gmail.emailAddress}: reconnect to keep importing.`
                : "Optional: connect Gmail (read-only) to import your past order emails."}
            </p>
            <Link
              href="/settings/email"
              className={buttonVariants({
                variant: "outline",
                className: "justify-self-start",
              })}
            >
              {gmail ? "Manage connected email" : "Connect Gmail"}
            </Link>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Gmail auto-forward</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <p className="text-muted-foreground">
            Let Gmail forward order emails automatically, using a filter you
            control. This way KeepTrack never gets access to your inbox.
          </p>
          <Link
            href="/onboarding?tab=auto-forward"
            className={buttonVariants({
              variant: "outline",
              className: "justify-self-start",
            })}
          >
            Set up or check Gmail forwarding
          </Link>
        </CardContent>
      </Card>

      {process.env.NODE_ENV !== "production" && (
        <Card>
          <CardHeader>
            <CardTitle>Developer tools</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="text-muted-foreground">
              Test the email pipeline without a mail provider: paste an
              email&apos;s text.
            </p>
            <Link
              href="/dev/inbound"
              className={buttonVariants({
                variant: "outline",
                className: "justify-self-start",
              })}
            >
              Paste an email
            </Link>
          </CardContent>
        </Card>
      )}
    </>
  );

  const notifications = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
        </CardHeader>
        <CardContent>
          <PushSettings vapidPublicKey={env().VAPID_PUBLIC_KEY ?? null} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reminders &amp; preferences</CardTitle>
        </CardHeader>
        <CardContent>
          <ReminderSettingsForm
            zones={timeZoneOptions(user.timezone)}
            initial={{
              reminderHour: user.reminderHour,
              timezone: user.timezone,
              emailRemindersEnabled: user.emailRemindersEnabled,
              defaultCurrency: user.defaultCurrency,
            }}
          />
        </CardContent>
      </Card>
    </>
  );

  const account = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Account</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted-foreground">Email</dt>
            <dd data-testid="account-email" className="break-all">
              {user.email}
            </dd>
            <dt className="text-muted-foreground">Timezone</dt>
            <dd data-testid="account-timezone">{user.timezone}</dd>
            <dt className="text-muted-foreground">Currency</dt>
            <dd>{user.defaultCurrency}</dd>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your data</CardTitle>
        </CardHeader>
        <CardContent>
          <YourData email={user.email} />
        </CardContent>
      </Card>
    </>
  );

  return <SettingsTabs panels={{ general, email, notifications, account }} />;
}
