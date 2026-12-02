import {
  MAX_ATTACHMENT_BYTES,
  MAX_PDF_ATTACHMENTS,
} from "@/lib/ingest/postmark";
import {
  gmailToRawEmail,
  messageParts,
  type GmailMessage,
} from "@/lib/email-connections/gmail/messages";
import type { FetchLike } from "@/lib/email-connections/gmail/oauth";
import type { RawEmail } from "@/lib/ingest/types";

/**
 * Gmail REST API (read-only) with plain fetch. Errors carry a short code
 * and whether a later retry may work; never message content.
 */

export class GmailApiError extends Error {
  constructor(
    /** unauthorized | not_found | rate_limited | unavailable | network | bad_response | history_expired */
    public code: string,
    public retryable: boolean,
    public status = 0,
  ) {
    super(code);
  }
}

export type GmailClientOptions = {
  baseUrl: string;
  /** `force`: the last token was refused (401); get a fresh one. */
  accessToken: (force?: boolean) => Promise<string>;
  fetch?: FetchLike;
  /** Waits between retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
};

const RETRIES = 3;

export function gmailClient(o: GmailClientOptions) {
  const doFetch = o.fetch ?? fetch;
  const sleep =
    o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function get<T>(path: string, params: Record<string, string> = {}) {
    const url = new URL(`/gmail/v1/users/me/${path}`, o.baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      // Outside the network try: a refused refresh (access ended) must
      // surface as itself, not be retried as a network error.
      const token = await o.accessToken(refreshed);
      let res: Response;
      try {
        res = await doFetch(url, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        if (attempt < RETRIES) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new GmailApiError("network", true);
      }
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as T | null;
        if (json === null) throw new GmailApiError("bad_response", true);
        return json;
      }
      // 429, 5xx and 403 rate-limit reasons: Google asks us to slow down;
      // back off, then give up for now (the next batch carries on).
      let reason = "";
      if (res.status === 403) {
        const body = (await res.json().catch(() => null)) as {
          error?: { errors?: { reason?: string }[] };
        } | null;
        reason = body?.error?.errors?.[0]?.reason ?? "";
      }
      const rateLimited403 = res.status === 403 && /ratelimit/i.test(reason);
      const busy = res.status === 429 || res.status >= 500 || rateLimited403;
      if (busy && attempt < RETRIES) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter, 30) * 1000
            : 1000 * 2 ** attempt,
        );
        continue;
      }
      if (res.status === 401) {
        // Expired early or revoked: one fresh token, then give up. A revoked
        // grant fails the refresh itself (GoogleOAuthError invalid_grant).
        if (!refreshed) {
          refreshed = true;
          continue;
        }
        throw new GmailApiError("unauthorized", false, 401);
      }
      if (res.status === 404) throw new GmailApiError("not_found", false, 404);
      // Permission missing (e.g. the Gmail box unticked, or API disabled).
      if (res.status === 403 && !busy)
        throw new GmailApiError("forbidden", false, 403);
      if (busy)
        throw new GmailApiError(
          res.status >= 500 ? "unavailable" : "rate_limited",
          true,
          res.status,
        );
      throw new GmailApiError("bad_response", false, res.status);
    }
  }

  return {
    /** The mailbox's current history id (sync checkpoint) and address. */
    profile: () => get<{ emailAddress: string; historyId: string }>("profile"),

    /** One page of matching message ids (newest first, as Gmail returns them). */
    async list(q: string, pageToken: string | null, maxResults = 100) {
      const r = await get<{
        messages?: { id: string; threadId: string }[];
        nextPageToken?: string;
      }>("messages", {
        q,
        maxResults: String(maxResults),
        includeSpamTrash: "false",
        ...(pageToken ? { pageToken } : {}),
      });
      return {
        ids: (r.messages ?? []).map((m) => m.id),
        nextPageToken: r.nextPageToken ?? null,
      };
    },

    /** Subject, labels and arrival time: is a new message worth reading? */
    async metadata(id: string) {
      const m = await get<
        Pick<GmailMessage, "id" | "internalDate" | "payload"> & {
          labelIds?: string[];
        }
      >(`messages/${id}`, { format: "metadata", metadataHeaders: "Subject" });
      return {
        id: m.id,
        internalDate: m.internalDate,
        labelIds: m.labelIds ?? [],
        subject:
          m.payload?.headers?.find((h) => h.name.toLowerCase() === "subject")
            ?.value ?? "",
      };
    },

    /** Just the arrival time (cheap), to read emails oldest first. */
    minimal: (id: string) =>
      get<Pick<GmailMessage, "id" | "internalDate">>(`messages/${id}`, {
        format: "minimal",
      }),

    /** The full message as RawEmail, with up to 5 PDFs of ≤ 5 MB. */
    async rawEmail(id: string): Promise<RawEmail> {
      const msg = await get<GmailMessage>(`messages/${id}`, {
        format: "full",
      });
      const pdfs: RawEmail["pdfAttachments"] = [];
      for (const ref of messageParts(msg).pdfs) {
        if (pdfs.length >= MAX_PDF_ATTACHMENTS) break;
        if (ref.size > MAX_ATTACHMENT_BYTES) continue;
        let data = ref.data;
        if (!data && ref.attachmentId) {
          try {
            const a = await get<{ data?: string }>(
              `messages/${id}/attachments/${ref.attachmentId}`,
            );
            data = a.data ?? null;
          } catch {
            data = null; // a missing invoice never blocks the email
          }
        }
        if (!data) continue;
        const buf = Buffer.from(data, "base64url");
        if (buf.length > MAX_ATTACHMENT_BYTES) continue;
        pdfs.push({ name: ref.name, base64: buf.toString("base64") });
      }
      return gmailToRawEmail(msg, pdfs);
    },

    /** Messages added since a checkpoint (Phase 4 sync). */
    async history(startHistoryId: string, pageToken: string | null) {
      try {
        const r = await get<{
          history?: { messagesAdded?: { message: { id: string } }[] }[];
          historyId?: string;
          nextPageToken?: string;
        }>("history", {
          startHistoryId,
          historyTypes: "messageAdded",
          ...(pageToken ? { pageToken } : {}),
        });
        return {
          ids: (r.history ?? []).flatMap(
            (h) => h.messagesAdded?.map((m) => m.message.id) ?? [],
          ),
          historyId: r.historyId ?? null,
          nextPageToken: r.nextPageToken ?? null,
        };
      } catch (e) {
        // Gmail forgets old checkpoints: 404 means "start over" (never silent).
        if (e instanceof GmailApiError && e.code === "not_found")
          throw new GmailApiError("history_expired", false, 404);
        throw e;
      }
    },
  };
}

export type GmailClient = ReturnType<typeof gmailClient>;
