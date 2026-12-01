import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { emailConnections } from "@/lib/db/schema";
import { accessTokenFor } from "@/lib/email-connections/connections";
import { gmailClient } from "@/lib/email-connections/gmail/client";
import { GoogleOAuthError } from "@/lib/email-connections/gmail/oauth";
import { env } from "@/lib/env";
import type { RawEmail } from "@/lib/ingest/types";

/**
 * What an imported email's row stores (encrypted): where to fetch it, never
 * the email itself. Processing fetches it into memory for one run.
 */
export type GmailRef = {
  provider: "gmail";
  connectionId: string;
  messageId: string;
};

export function isGmailRef(v: unknown): v is GmailRef {
  return (
    typeof v === "object" &&
    v !== null &&
    (v as GmailRef).provider === "gmail" &&
    typeof (v as GmailRef).connectionId === "string" &&
    typeof (v as GmailRef).messageId === "string"
  );
}

/** Fetches the message, only through the email owner's own connection. */
export async function fetchGmailMessage(
  userId: string,
  ref: GmailRef,
): Promise<RawEmail> {
  const owned = await getDb().query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.id, ref.connectionId),
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: { id: true },
  });
  if (!owned) throw new GoogleOAuthError("not_connected");
  return gmailClient({
    baseUrl: env().GMAIL_API_BASE_URL,
    accessToken: () => accessTokenFor(ref.connectionId),
  }).rawEmail(ref.messageId);
}
