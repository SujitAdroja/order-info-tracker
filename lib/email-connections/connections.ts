import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { decryptAny, encrypt } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import {
  emailConnections,
  emailSyncJobs,
  inboundEmails,
  type EmailConnectionStatus,
} from "@/lib/db/schema";
import { decryptionKeys, env, gmailImportEnabled } from "@/lib/env";
import {
  GoogleOAuthError,
  refreshAccessToken,
  revokeToken,
  type FetchLike,
  type GoogleAccount,
  type OAuthConfig,
  type TokenSet,
} from "@/lib/email-connections/gmail/oauth";

/**
 * Connected email (Gmail): one mailbox per user, tokens encrypted at rest and
 * only ever used on the server. Every query is scoped to the user id.
 */

export function oauthConfig(): OAuthConfig {
  const e = env();
  if (!gmailImportEnabled()) throw new Error("gmail_not_configured");
  return {
    clientId: e.GMAIL_OAUTH_CLIENT_ID!,
    clientSecret: e.GMAIL_OAUTH_CLIENT_SECRET!,
    authorizeUrl: e.GOOGLE_OAUTH_AUTHORIZE_URL,
    tokenBaseUrl: e.GOOGLE_OAUTH_BASE_URL,
  };
}

function key(): string {
  const k = env().DATA_ENCRYPTION_KEY;
  if (!k) throw new Error("encryption_not_configured");
  return k;
}

/** What the app may show about a connection (never tokens). */
export type ConnectionView = {
  id: string;
  emailAddress: string;
  status: EmailConnectionStatus;
  syncEnabled: boolean;
  lastSyncedAt: Date | null;
  lastSyncStatus: string | null;
  createdAt: Date;
};

const VIEW_COLUMNS = {
  id: true,
  emailAddress: true,
  status: true,
  syncEnabled: true,
  lastSyncedAt: true,
  lastSyncStatus: true,
  createdAt: true,
} as const;

/** The user's current (not disconnected) mailbox, if any. */
export async function getConnection(
  userId: string,
): Promise<ConnectionView | null> {
  const row = await getDb().query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: VIEW_COLUMNS,
  });
  return row ?? null;
}

export type SaveResult =
  | { kind: "connected"; reconnected: boolean }
  /** Another Gmail is already connected: the user must disconnect it first. */
  | { kind: "other_account"; emailAddress: string };

/**
 * Stores a mailbox after a successful consent. The same Google account
 * reconnecting (after expiry or a revoke) gets fresh tokens; a different
 * account is refused, never silently swapped in.
 */
export async function saveConnection(
  userId: string,
  account: GoogleAccount,
  tokens: TokenSet,
): Promise<SaveResult> {
  const db = getDb();
  const k = key();
  const sealed = {
    encryptedAccessToken: encrypt(tokens.accessToken, k),
    tokenExpiresAt: tokens.expiresAt,
    scopes: tokens.scopes.join(" "),
    status: "connected" as const,
  };

  const existing = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: { id: true, providerAccountId: true, emailAddress: true },
  });
  if (existing && existing.providerAccountId !== account.sub)
    return { kind: "other_account", emailAddress: existing.emailAddress };

  if (existing) {
    await db
      .update(emailConnections)
      .set({
        ...sealed,
        emailAddress: account.email,
        // Keep the old refresh token if Google didn't send a new one.
        ...(tokens.refreshToken
          ? { encryptedRefreshToken: encrypt(tokens.refreshToken, k) }
          : {}),
      })
      .where(eq(emailConnections.id, existing.id));
    await audit(userId, "gmail.connect", { reconnected: true });
    return { kind: "connected", reconnected: true };
  }

  if (!tokens.refreshToken) throw new GoogleOAuthError("no_refresh_token");
  const [row] = await db
    .insert(emailConnections)
    .values({
      ...sealed,
      userId,
      provider: "gmail",
      providerAccountId: account.sub,
      emailAddress: account.email,
      encryptedRefreshToken: encrypt(tokens.refreshToken, k),
    })
    // A second tab finishing at the same moment: the unique index decides.
    .onConflictDoNothing()
    .returning({ id: emailConnections.id });
  if (!row) {
    const winner = await getConnection(userId);
    return winner && winner.emailAddress !== account.email
      ? { kind: "other_account", emailAddress: winner.emailAddress }
      : { kind: "connected", reconnected: true };
  }
  await audit(userId, "gmail.connect", { reconnected: false });
  return { kind: "connected", reconnected: false };
}

/**
 * A usable access token for the connection, refreshed when it's about to
 * expire. A refresh Google refuses marks the connection `expired` (the user
 * must reconnect) and throws `GoogleOAuthError("invalid_grant")`.
 */
export async function accessTokenFor(
  connectionId: string,
  deps: { fetch?: FetchLike; now?: number; force?: boolean } = {},
): Promise<string> {
  const db = getDb();
  const now = deps.now ?? Date.now();
  const c = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.id, connectionId),
      isNull(emailConnections.disconnectedAt),
    ),
  });
  if (!c || c.status !== "connected" || !c.encryptedRefreshToken)
    throw new GoogleOAuthError("not_connected");
  const k = key();
  if (
    !deps.force &&
    c.encryptedAccessToken &&
    c.tokenExpiresAt &&
    c.tokenExpiresAt.getTime() - now > 60_000
  ) {
    return decryptAny(c.encryptedAccessToken, decryptionKeys()).toString(
      "utf8",
    );
  }
  try {
    const fresh = await refreshAccessToken(
      oauthConfig(),
      decryptAny(c.encryptedRefreshToken, decryptionKeys()).toString("utf8"),
      deps.fetch,
      now,
    );
    await db
      .update(emailConnections)
      .set({
        encryptedAccessToken: encrypt(fresh.accessToken, k),
        tokenExpiresAt: fresh.expiresAt,
        ...(fresh.refreshToken
          ? { encryptedRefreshToken: encrypt(fresh.refreshToken, k) }
          : {}),
      })
      .where(eq(emailConnections.id, c.id));
    return fresh.accessToken;
  } catch (error) {
    if (error instanceof GoogleOAuthError && error.code === "invalid_grant") {
      await markConnection(c.id, "expired", "reconnect_needed");
    }
    throw error;
  }
}

/** Expired / revoked: tokens are useless, so they're dropped; sync stops. */
export async function markConnection(
  connectionId: string,
  status: Extract<EmailConnectionStatus, "expired" | "revoked">,
  lastSyncStatus: string,
) {
  const db = getDb();
  await db
    .update(emailConnections)
    .set({
      status,
      lastSyncStatus,
      encryptedAccessToken: null,
      tokenExpiresAt: null,
    })
    .where(eq(emailConnections.id, connectionId));
  await db
    .update(emailSyncJobs)
    .set({
      status: "failed",
      errorSummary: "access_ended",
      completedAt: new Date(),
      leaseUntil: null,
    })
    .where(
      and(
        eq(emailSyncJobs.connectionId, connectionId),
        inArray(emailSyncJobs.status, ["queued", "running"]),
      ),
    );
  // Emails not read yet: released, so an import after reconnecting takes them.
  await db
    .update(inboundEmails)
    .set({
      status: "ignored",
      errorCode: "gmail_disconnected",
      rawEncrypted: null,
      processedAt: new Date(),
    })
    .where(
      and(
        inArray(inboundEmails.status, ["pending", "failed"]),
        sql`${inboundEmails.syncJobId} in (select id from email_sync_jobs where connection_id = ${connectionId})`,
      ),
    );
}

/**
 * Disconnect: stop sync and jobs, revoke at Google, delete the tokens, keep
 * the row (marked disconnected) and every order already imported.
 */
export async function disconnect(
  userId: string,
  deps: { fetch?: FetchLike } = {},
): Promise<boolean> {
  const db = getDb();
  const c = await db.query.emailConnections.findFirst({
    where: and(
      eq(emailConnections.userId, userId),
      isNull(emailConnections.disconnectedAt),
    ),
    columns: {
      id: true,
      encryptedRefreshToken: true,
      encryptedAccessToken: true,
    },
  });
  if (!c) return false;

  await db.transaction(async (tx) => {
    await tx
      .update(emailSyncJobs)
      .set({ status: "cancelled", completedAt: new Date() })
      .where(
        and(
          eq(emailSyncJobs.connectionId, c.id),
          inArray(emailSyncJobs.status, ["queued", "running"]),
        ),
      );
    await tx
      .update(emailConnections)
      .set({
        status: "disconnected",
        disconnectedAt: new Date(),
        syncEnabled: false,
        encryptedAccessToken: null,
        encryptedRefreshToken: null,
        tokenExpiresAt: null,
      })
      .where(eq(emailConnections.id, c.id));
    // Imported emails not read yet: their pointers go, and a later import
    // (after reconnecting) can take them again.
    await tx
      .update(inboundEmails)
      .set({
        status: "ignored",
        errorCode: "gmail_disconnected",
        rawEncrypted: null,
        processedAt: new Date(),
      })
      .where(
        and(
          eq(inboundEmails.userId, userId),
          eq(inboundEmails.source, "gmail"),
          inArray(inboundEmails.status, ["pending", "failed"]),
        ),
      );
  });

  // After the tokens are gone locally, so a Google outage can't block it.
  const revoked = await revokeSealed(c, deps.fetch);
  await audit(userId, "gmail.disconnect", { revoked });
  return true;
}

/** Revokes whichever token we still hold (refresh first: it revokes all). */
async function revokeSealed(
  c: {
    encryptedRefreshToken: Buffer | null;
    encryptedAccessToken: Buffer | null;
  },
  fetchImpl?: FetchLike,
): Promise<boolean> {
  const sealed = c.encryptedRefreshToken ?? c.encryptedAccessToken;
  if (!sealed || !gmailImportEnabled()) return false;
  try {
    const token = decryptAny(sealed, decryptionKeys()).toString("utf8");
    return await revokeToken(oauthConfig(), token, fetchImpl);
  } catch {
    return false;
  }
}

/** Account deletion: revoke every grant we still hold (best effort). */
export async function revokeAllForUser(
  userId: string,
  deps: { fetch?: FetchLike } = {},
): Promise<void> {
  const rows = await getDb().query.emailConnections.findMany({
    where: eq(emailConnections.userId, userId),
    columns: { encryptedRefreshToken: true, encryptedAccessToken: true },
  });
  for (const c of rows) await revokeSealed(c, deps.fetch);
}
