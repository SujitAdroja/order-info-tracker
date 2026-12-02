import type { Metadata } from "next";
import { ContactLine, LegalPage } from "@/components/marketing/legal-page";

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What KeepTrack stores, why, and for how long, including how optional Gmail import works. Plain words, no surprises.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy" updated="2 December 2026">
      <p>
        KeepTrack tracks your orders and reminds you about return windows. This
        page explains, in plain words, what we store, why, who helps us run the
        service, and how to get your data or delete it.
      </p>

      <h2>Your inbox: forwarding by default, Gmail only if you choose</h2>
      <p>
        By default, KeepTrack never gets access to your inbox. You forward only
        the emails you choose to your private KeepTrack address, or set up a
        Gmail filter that forwards matching emails. Google sign-in, if offered,
        only shares your name and email address, and never connects your
        mailbox.
      </p>
      <p>
        You can also choose to connect one Gmail account so KeepTrack can find
        your order emails for you. This is optional, read-only, and you can
        disconnect at any time. The next section explains exactly what that
        means.
      </p>

      <h2>If you connect Gmail (optional)</h2>
      <ul>
        <li>
          <strong>The permission.</strong> Google asks you to allow KeepTrack to
          &ldquo;view your email messages and settings&rdquo; (read-only
          access). Google only offers this for the whole mailbox, not for order
          emails alone, so KeepTrack limits itself as described here. It can
          never send, delete, change or label anything in your Gmail, and it
          never sees your Google password.
        </li>
        <li>
          <strong>What KeepTrack reads.</strong> Only when you start an import
          (for the period you choose and confirm), press &ldquo;Check
          now&rdquo;, or turn on automatic checking: it searches your Gmail for
          emails whose subject mentions an order, shipping, delivery, return,
          refund or invoice, and opens only those. To check new emails, it looks
          at the subject line of each new email to decide whether it is about an
          order; emails that aren&apos;t are not opened, and nothing about them
          is kept.
        </li>
        <li>
          <strong>What KeepTrack keeps.</strong> The same as for a forwarded
          email: the order details it reads (store, order number, dates, items,
          amounts), the sender&apos;s domain, the kind of email and the Gmail
          message&apos;s reference, so it isn&apos;t read twice. The email
          itself is read in memory and never saved. Emails it can&apos;t place
          go to Review with what was read, kept encrypted for up to 30 days.
        </li>
        <li>
          <strong>Access keys.</strong> The keys Google gives KeepTrack are
          stored encrypted, used only on our servers, and never shown to your
          browser or written to logs.
        </li>
        <li>
          <strong>Automatic checking</strong> for new order emails is off until
          you turn it on, and you can turn it off at any time without
          disconnecting.
        </li>
        <li>
          <strong>Disconnecting.</strong> In Settings &rarr; Connected email, or
          in your Google Account (Security &rarr; Third-party connections).
          KeepTrack then deletes its access keys, asks Google to cancel the
          access, and stops any import in progress. Orders already imported stay
          in your account until you delete them or your account. Deleting your
          account also disconnects Gmail.
        </li>
        <li>
          <strong>People.</strong> Nobody at KeepTrack reads your emails. The
          only exceptions are if you ask us to (for example, to look into a
          problem), for security reasons such as investigating abuse, or where
          the law requires it.
        </li>
        <li>
          <strong>Google API Services.</strong> KeepTrack&apos;s use and
          transfer of information received from Google APIs to any other app
          will adhere to the{" "}
          <a
            className="underline underline-offset-4"
            href="https://developers.google.com/terms/api-services-user-data-policy"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. Gmail data is used only to
          track your orders, returns and refunds in KeepTrack. It is never sold,
          never used for advertising, never used to train AI models, and never
          shared, except with the services below that run KeepTrack, or if the
          law requires it.
        </li>
      </ul>

      <h2>What we store</h2>
      <ul>
        <li>
          Your account: email address, name (if Google provides it), timezone,
          currency and reminder settings.
        </li>
        <li>Your private forwarding address.</li>
        <li>
          If you connect Gmail: its address, the encrypted access keys, whether
          automatic checking is on, and a record of each import or check (when
          it ran and how many emails were added, updated or sent to Review).
        </li>
        <li>
          Purchases: store, order number, dates, prices, item names, serial
          numbers and notes — whether you typed them or we read them from an
          email.
        </li>
        <li>
          For each email you send us or KeepTrack reads from Gmail: when it
          arrived, the sender&apos;s domain (for example amazon.in), what kind
          of email it was and which purchase it updated. For forwarded emails we
          keep a one-way fingerprint of the subject line, not the subject
          itself.
        </li>
        <li>Reminders we scheduled and whether they were sent.</li>
        <li>
          For notifications: the push address your browser gives us for each
          device you turn them on for.
        </li>
        <li>
          A security log of account events (sign-ins, exports, settings changes,
          deletion) without email content.
        </li>
      </ul>

      <h2>Emails you forward or import</h2>
      <ul>
        <li>
          A forwarded email is stored encrypted only while we read it, then
          deleted. A daily job removes any copy older than 24 hours, whatever
          happened. An email read from Gmail is never stored: KeepTrack fetches
          it, reads it in memory, and keeps only the order details.
        </li>
        <li>
          We never show the original email&apos;s HTML and never follow its
          links.
        </li>
        <li>
          Your purchase page lists exactly what we kept from each email
          (&ldquo;What we stored from your emails&rdquo;).
        </li>
      </ul>

      <h2>Services that help us run KeepTrack</h2>
      <ul>
        <li>
          <strong>Vercel</strong> hosts the app. Its request logs include IP
          addresses.
        </li>
        <li>
          <strong>Neon</strong> hosts the database (Singapore region).
        </li>
        <li>
          <strong>Resend</strong> sends sign-in and reminder emails and receives
          the emails you forward. Resend keeps its own copy of received emails
          for its retention period (up to 30 days on our current plan).
        </li>
        <li>
          <strong>Google</strong> (only if you connect Gmail): KeepTrack reads
          your order emails through Google&apos;s Gmail API, as described above.
        </li>
        <li>
          <strong>Push services</strong> from Google, Apple or Mozilla deliver
          notifications to your devices. The content is encrypted end to end.
        </li>
        <li>
          <strong>Anthropic</strong> (only if automatic reading is turned on —
          it is currently off): emails no built-in reader understands may be
          sent to Anthropic&apos;s Claude API to extract order details. Before
          sending, we remove addresses, phone numbers, card numbers and one-time
          codes. Under Anthropic&apos;s commercial terms, API data isn&apos;t
          used to train models.
        </li>
      </ul>
      <p>
        We don&apos;t sell your data, show ads, or use analytics or tracking
        cookies.
      </p>

      <h2>Cookies</h2>
      <p>
        Only what sign-in needs: a session cookie, and a short-lived cookie that
        remembers which address we sent your sign-in code to. On your device,
        the app may keep a copy of your dashboard so you can see it offline;
        logging out deletes it.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>
          <strong>Download your data</strong> any time from Settings (JSON and
          CSV).
        </li>
        <li>
          <strong>Delete your account</strong> from Settings. Your purchases,
          reminders, settings, devices, email history and Gmail connection are
          deleted immediately, and Google is asked to cancel KeepTrack&apos;s
          access. Your forwarding address stops working and is never given to
          anyone else. Security log entries stay without any link to you.
        </li>
        <li>
          <strong>Disconnect Gmail</strong> or turn automatic checking off in
          Settings &rarr; Connected email, or remove KeepTrack in your Google
          Account.
        </li>
        <li>
          <strong>Get a new forwarding address</strong> if yours leaked; the old
          one stops after 7 days.
        </li>
        <li>
          <strong>Turn notifications or reminder emails off</strong> in
          Settings.
        </li>
      </ul>

      <ContactLine />
    </LegalPage>
  );
}
