import { GMAIL_FILTER_SUBJECT } from "@/lib/gmail-filter";
import type { RawEmail } from "@/lib/ingest/types";

/**
 * Pure helpers for Gmail messages: the import search, and turning Gmail's
 * `format=full` message into the RawEmail the existing pipeline reads.
 * No network here, so it's all unit-tested.
 */

export type GmailHeader = { name: string; value: string };
export type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
};
export type GmailMessage = {
  id: string;
  threadId?: string;
  internalDate?: string; // ms since epoch, as a string
  payload?: GmailPart;
};

/** Extra subject words for stores that send from their own domain (most Shopify brands). */
const SUBJECT_EXTRA = [
  '"order confirmed"',
  '"order placed"',
  '"out for delivery"',
  "replacement",
  "pickup",
] as const;

/**
 * What the import asks Gmail for: emails whose subject has an order word
 * (from any sender, so brand stores on their own domain count too), in the
 * chosen period. Sent mail, drafts, chats, spam and trash are left out.
 * Newsletters that slip through are dropped by the normal reader. Not
 * exhaustive by design: anything missed can still be forwarded.
 */
export function buildImportQuery(after: Date | null): string {
  const words = [...GMAIL_FILTER_SUBJECT, ...SUBJECT_EXTRA].join(" OR ");
  const parts = [`subject:(${words})`, "-in:sent -in:drafts -in:chats"];
  if (after) parts.push(`after:${Math.floor(after.getTime() / 1000)}`);
  return parts.join(" ");
}

const SUBJECT_WORDS = [...GMAIL_FILTER_SUBJECT, ...SUBJECT_EXTRA].map((w) =>
  w.replace(/"/g, "").toLowerCase(),
);
const SKIP_LABELS = new Set(["SENT", "DRAFT", "SPAM", "TRASH", "CHAT"]);

/**
 * The same filter as the search, for messages found another way (Gmail's
 * change history lists every new message, not just matching ones).
 */
export function matchesImport(subject: string, labelIds: string[]): boolean {
  if (labelIds.some((l) => SKIP_LABELS.has(l))) return false;
  const s = subject.toLowerCase();
  return SUBJECT_WORDS.some((w) =>
    new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(s),
  );
}

function header(headers: GmailHeader[] | undefined, name: string) {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name.toLowerCase() === lower)?.value ?? null;
}

function charsetOf(part: GmailPart): string {
  const ct = header(part.headers, "Content-Type") ?? "";
  const m = ct.match(/charset="?([\w-]+)"?/i);
  return m ? m[1].toLowerCase() : "utf-8";
}

/** Gmail bodies are base64url; Gmail already undid any transfer encoding. */
export function decodeBody(data: string, charset = "utf-8"): string {
  const bytes = Buffer.from(data, "base64url");
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function isPdfPart(p: GmailPart): boolean {
  return (
    p.mimeType?.toLowerCase() === "application/pdf" ||
    Boolean(p.filename?.toLowerCase().endsWith(".pdf"))
  );
}

/** Every leaf part, depth first (Gmail nests multipart/alternative etc.). */
function leaves(part: GmailPart | undefined, out: GmailPart[] = []) {
  if (!part) return out;
  if (part.parts?.length) for (const p of part.parts) leaves(p, out);
  else out.push(part);
  return out;
}

export type PdfRef = {
  name: string;
  size: number;
  /** Inline content (small PDFs), else fetch it by attachment id. */
  data: string | null;
  attachmentId: string | null;
};

/** The parts we need: first HTML and text bodies (not attachments), and PDFs. */
export function messageParts(msg: GmailMessage): {
  html: string | null;
  text: string | null;
  pdfs: PdfRef[];
} {
  let html: string | null = null;
  let text: string | null = null;
  const pdfs: PdfRef[] = [];
  for (const p of leaves(msg.payload)) {
    const type = p.mimeType?.toLowerCase() ?? "";
    if (isPdfPart(p)) {
      pdfs.push({
        name: (p.filename || "attachment.pdf").slice(0, 200),
        size: p.body?.size ?? 0,
        data: p.body?.data ?? null,
        attachmentId: p.body?.attachmentId ?? null,
      });
      continue;
    }
    if (p.filename) continue; // some other attachment: never read
    if (!p.body?.data) continue;
    if (type === "text/html" && html === null)
      html = decodeBody(p.body.data, charsetOf(p));
    else if (type === "text/plain" && text === null)
      text = decodeBody(p.body.data, charsetOf(p));
  }
  return { html, text, pdfs };
}

/** The message in the shape every inbound provider produces. */
export function gmailToRawEmail(
  msg: GmailMessage,
  pdfAttachments: RawEmail["pdfAttachments"],
): RawEmail {
  const headers = msg.payload?.headers ?? [];
  const { html, text } = messageParts(msg);
  const internal = Number(msg.internalDate);
  return {
    from: header(headers, "From") ?? "",
    to: (header(headers, "To") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    subject: header(headers, "Subject") ?? "",
    date:
      header(headers, "Date") ??
      (Number.isFinite(internal) && internal > 0
        ? new Date(internal).toISOString()
        : null),
    text,
    html,
    headers: headers.map((h) => ({ name: h.name, value: h.value })),
    pdfAttachments,
  };
}

/** Gmail's own arrival time; the import reads oldest first by it. */
export function internalDateOf(msg: Pick<GmailMessage, "internalDate">) {
  const ms = Number(msg.internalDate);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
}
