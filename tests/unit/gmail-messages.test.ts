import { describe, expect, it, vi } from "vitest";
import {
  GmailApiError,
  gmailClient,
} from "@/lib/email-connections/gmail/client";
import { GoogleOAuthError } from "@/lib/email-connections/gmail/oauth";
import {
  buildImportQuery,
  decodeBody,
  gmailToRawEmail,
  internalDateOf,
  matchesImport,
  messageParts,
  type GmailMessage,
} from "@/lib/email-connections/gmail/messages";

const b64 = (s: string | Buffer) =>
  (typeof s === "string" ? Buffer.from(s, "utf8") : s).toString("base64url");

const message: GmailMessage = {
  id: "m1",
  internalDate: String(Date.UTC(2026, 10, 3, 4, 30)),
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: "Shop <orders@shop.example>" },
      { name: "To", value: "me@example.test, other@example.test" },
      { name: "Subject", value: "Your order #1042 is confirmed" },
      { name: "Date", value: "Tue, 3 Nov 2026 10:00:00 +0530" },
    ],
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          {
            mimeType: "text/plain",
            headers: [
              { name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
            ],
            body: { data: b64("Order #1042 — Total ₹1,299") },
          },
          {
            mimeType: "text/html",
            body: { data: b64("<p>Order #1042 — Total ₹1,299</p>") },
          },
        ],
      },
      {
        mimeType: "application/pdf",
        filename: "invoice.pdf",
        body: { size: 2048, attachmentId: "att-1" },
      },
      {
        mimeType: "image/png",
        filename: "logo.png",
        body: { size: 10, data: b64("png") },
      },
    ],
  },
};

describe("buildImportQuery", () => {
  it("looks for order words in the subject, within the period, not sent mail", () => {
    const q = buildImportQuery(new Date("2026-06-01T00:00:00+05:30"));
    expect(q).toMatch(/^subject:\(order OR shipped OR /);
    expect(q).toContain('"out for delivery"');
    expect(q).toContain("refund");
    expect(q).toContain("-in:sent -in:drafts -in:chats");
    expect(q).toContain(
      `after:${Math.floor(Date.parse("2026-06-01T00:00:00+05:30") / 1000)}`,
    );
  });
  it("has no date limit for all history", () => {
    expect(buildImportQuery(null)).not.toContain("after:");
  });
});

describe("Gmail message → RawEmail", () => {
  it("reads headers, both bodies and finds the PDF (not other attachments)", () => {
    const parts = messageParts(message);
    expect(parts.text).toBe("Order #1042 — Total ₹1,299");
    expect(parts.html).toBe("<p>Order #1042 — Total ₹1,299</p>");
    expect(parts.pdfs).toEqual([
      { name: "invoice.pdf", size: 2048, data: null, attachmentId: "att-1" },
    ]);
    const raw = gmailToRawEmail(message, [
      { name: "invoice.pdf", base64: "QQ==" },
    ]);
    expect(raw).toMatchObject({
      from: "Shop <orders@shop.example>",
      to: ["me@example.test", "other@example.test"],
      subject: "Your order #1042 is confirmed",
      date: "Tue, 3 Nov 2026 10:00:00 +0530",
      pdfAttachments: [{ name: "invoice.pdf", base64: "QQ==" }],
    });
  });

  it("decodes other charsets, and falls back to UTF-8 for unknown ones", () => {
    const latin1 = Buffer.from([0x43, 0x61, 0x66, 0xe9]); // "Café"
    expect(decodeBody(b64(latin1), "iso-8859-1")).toBe("Café");
    expect(decodeBody(b64("hello"), "x-unknown")).toBe("hello");
  });

  it("uses Gmail's arrival time when the Date header is missing", () => {
    const noDate: GmailMessage = {
      ...message,
      payload: { ...message.payload, headers: [] },
    };
    expect(gmailToRawEmail(noDate, []).date).toBe("2026-11-03T04:30:00.000Z");
    expect(internalDateOf(message)?.toISOString()).toBe(
      "2026-11-03T04:30:00.000Z",
    );
    expect(internalDateOf({ internalDate: undefined })).toBeNull();
  });

  it("a single-part plain email works too", () => {
    const simple: GmailMessage = {
      id: "m2",
      payload: {
        mimeType: "text/plain",
        headers: [{ name: "subject", value: "Shipped" }],
        body: { data: b64("Your parcel shipped") },
      },
    };
    const raw = gmailToRawEmail(simple, []);
    expect(raw.subject).toBe("Shipped");
    expect(raw.text).toBe("Your parcel shipped");
    expect(raw.html).toBeNull();
  });
});

describe("gmailClient", () => {
  const json = (status: number, body: unknown, headers = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const client = (f: (url: URL) => Response | Promise<Response>) =>
    gmailClient({
      baseUrl: "https://gmail.example",
      accessToken: async () => "at-1",
      fetch: (async (url: URL) => f(url)) as unknown as typeof fetch,
      sleep: async () => {},
    });

  it("lists with the query, page token and bearer token", async () => {
    const seen: URL[] = [];
    const f = vi.fn(async (url: URL, init?: RequestInit) => {
      seen.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe(
        "Bearer at-1",
      );
      return json(200, {
        messages: [{ id: "a", threadId: "t" }],
        nextPageToken: "p2",
      });
    });
    const c = gmailClient({
      baseUrl: "https://gmail.example",
      accessToken: async () => "at-1",
      fetch: f as unknown as typeof fetch,
    });
    expect(await c.list("subject:(order)", "p1")).toEqual({
      ids: ["a"],
      nextPageToken: "p2",
    });
    expect(seen[0].pathname).toBe("/gmail/v1/users/me/messages");
    expect(seen[0].searchParams.get("q")).toBe("subject:(order)");
    expect(seen[0].searchParams.get("pageToken")).toBe("p1");
  });

  it("backs off on 429 / 5xx and succeeds", async () => {
    let n = 0;
    const c = client(() =>
      ++n < 3
        ? json(n === 1 ? 429 : 503, {})
        : json(200, { historyId: "9", emailAddress: "x" }),
    );
    expect((await c.profile()).historyId).toBe("9");
    expect(n).toBe(3);
  });

  it("gives up as retryable when Google stays busy", async () => {
    const c = client(() => json(429, {}));
    await expect(c.profile()).rejects.toMatchObject({
      code: "rate_limited",
      retryable: true,
    });
  });

  it("403 rate limit is retryable; 403 permission is not", async () => {
    const limited = client(() =>
      json(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }),
    );
    await expect(limited.profile()).rejects.toMatchObject({
      code: "rate_limited",
      retryable: true,
    });
    const forbidden = client(() =>
      json(403, { error: { errors: [{ reason: "insufficientPermissions" }] } }),
    );
    await expect(forbidden.profile()).rejects.toMatchObject({
      code: "forbidden",
      retryable: false,
    });
  });

  it("a deleted message is not_found; an expired history checkpoint says so", async () => {
    const c = client(() => json(404, {}));
    await expect(c.rawEmail("gone")).rejects.toMatchObject({
      code: "not_found",
      retryable: false,
    });
    await expect(c.history("123", null)).rejects.toBeInstanceOf(GmailApiError);
    await expect(c.history("123", null)).rejects.toMatchObject({
      code: "history_expired",
    });
  });

  it("fetches PDF attachments, skipping oversized ones", async () => {
    const big: GmailMessage = {
      ...message,
      payload: {
        ...message.payload,
        parts: [
          ...message.payload!.parts!,
          {
            mimeType: "application/pdf",
            filename: "huge.pdf",
            body: { size: 50 * 1024 * 1024, attachmentId: "att-big" },
          },
        ],
      },
    };
    const asked: string[] = [];
    const c = client((url) => {
      asked.push(url.pathname);
      if (url.pathname.endsWith("/attachments/att-1"))
        return json(200, { data: b64("%PDF-1.4") });
      return json(200, big);
    });
    const raw = await c.rawEmail("m1");
    expect(raw.pdfAttachments).toEqual([
      {
        name: "invoice.pdf",
        base64: Buffer.from("%PDF-1.4").toString("base64"),
      },
    ]);
    expect(asked.some((p) => p.endsWith("att-big"))).toBe(false);
  });
});

describe("matchesImport (for messages found via Gmail's change history)", () => {
  it("keeps order-ish subjects, drops personal mail, sent mail and spam", () => {
    expect(matchesImport("Your order #1042 is confirmed", ["INBOX"])).toBe(
      true,
    );
    expect(matchesImport("Refund initiated for your item", ["INBOX"])).toBe(
      true,
    );
    expect(matchesImport("Out for delivery today", ["INBOX"])).toBe(true);
    expect(matchesImport("Lunch on Sunday?", ["INBOX"])).toBe(false);
    expect(matchesImport("Your order is confirmed", ["SENT"])).toBe(false);
    expect(matchesImport("Your order shipped", ["SPAM"])).toBe(false);
    expect(matchesImport("Disorderly conduct", ["INBOX"])).toBe(false);
  });
});

describe("gmailClient: access tokens", () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("a 401 gets one fresh token, then succeeds", async () => {
    const asked: (boolean | undefined)[] = [];
    let calls = 0;
    const c = gmailClient({
      baseUrl: "https://gmail.example",
      accessToken: async (force) => {
        asked.push(force);
        return force ? "fresh" : "stale";
      },
      fetch: (async (_u: URL, init?: RequestInit) => {
        calls++;
        const auth = (init?.headers as Record<string, string>).authorization;
        return auth === "Bearer fresh"
          ? json(200, { emailAddress: "x", historyId: "5" })
          : json(401, {});
      }) as unknown as typeof fetch,
      sleep: async () => {},
    });
    expect((await c.profile()).historyId).toBe("5");
    expect(asked).toEqual([false, true]);
    expect(calls).toBe(2);
  });

  it("a refused refresh (access removed) surfaces as itself, not as a network retry", async () => {
    let calls = 0;
    const c = gmailClient({
      baseUrl: "https://gmail.example",
      accessToken: async (force) => {
        if (force) throw new GoogleOAuthError("invalid_grant");
        return "stale";
      },
      fetch: (async () => {
        calls++;
        return json(401, {});
      }) as unknown as typeof fetch,
      sleep: async () => {},
    });
    await expect(c.profile()).rejects.toMatchObject({ code: "invalid_grant" });
    expect(calls).toBe(1);
  });

  it("reads a message's subject and labels (metadata only)", async () => {
    const c = gmailClient({
      baseUrl: "https://gmail.example",
      accessToken: async () => "t",
      fetch: (async (url: URL) => {
        expect(url.searchParams.get("format")).toBe("metadata");
        return json(200, {
          id: "m9",
          internalDate: "1000",
          labelIds: ["INBOX", "CATEGORY_UPDATES"],
          payload: { headers: [{ name: "Subject", value: "Shipped!" }] },
        });
      }) as unknown as typeof fetch,
    });
    expect(await c.metadata("m9")).toEqual({
      id: "m9",
      internalDate: "1000",
      labelIds: ["INBOX", "CATEGORY_UPDATES"],
      subject: "Shipped!",
    });
  });
});
