import { addDaysISO, type ISODate } from "@/lib/dates";
import { parseLooseDate } from "@/lib/ingest/parse-utils";

/**
 * How far a return has got, when the email is about the request or the
 * pickup rather than the money. Stores write "refund" in all of these
 * ("the shipment for your refund request is out for pickup"), so the word
 * alone must not mean the refund has started.
 */
export type ReturnProgress =
  | { step: "requested" }
  /** `on`: the pickup day; null when the email doesn't say. */
  | { step: "pickup_scheduled"; on: ISODate | null }
  | { step: "picked_up" };

/** Not something that happened: "once it's picked up", "will be credited". */
const NOT_YET =
  /\b(?:once|after|when|if|until|unless|before|as soon as|not|unable|failed|cancel(?:l)?ed)\b/i;

const MONEY_DONE =
  "(?:initiated|processed|issued|started|credited|completed|deposited|transferred)";
/** The refund itself moved. "Refund request" is the request, not the money. */
const REFUND_MOVED = [
  new RegExp(
    `\\brefund\\b(?! request)[^\\n]{0,60}\\b(?:has been|have been|was|were|is being)\\s+(?:successfully\\s+)?${MONEY_DONE}\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:we've|we’ve|we have|has|have)\\s+(?:successfully\\s+)?${MONEY_DONE}\\b[^\\n]{0,30}\\brefund\\b(?! request)`,
    "i",
  ),
  new RegExp(
    `\\brefund(?: of [^\\n]{1,20})? (?:successfully )?${MONEY_DONE}\\b`,
    "i",
  ),
  /\b(?:has been|have been|was)\s+(?:successfully\s+)?(?:credited|deposited)\b/i,
];

const PICKED_UP =
  /\b(?:has been|have been|was|were|we've|we’ve|we have|successfully)\s+(?:successfully\s+)?picked[- ]?up\b|\bpick[- ]?up\s+(?:is |was |has been )?(?:complete|completed|successful|done)\b/i;
const OUT_FOR_PICKUP = /\bout for (?:return )?pick[- ]?up\b/i;
const PICKUP_SCHEDULED =
  /\bpick[- ]?up\b[^\n]{0,40}\b(?:scheduled|arranged|booked|confirmed)\b|\b(?:scheduled|arranged|booked)\b[^\n]{0,40}\bpick[- ]?up\b|\bwill be picked[- ]?up\b/i;
const REQUESTED =
  /\b(?:refund|return) request\b[^\n]{0,60}\b(?:received|raised|submitted|created|registered|initiated|placed|accepted|approved|confirmed)\b|\breceived your (?:refund|return) request\b/i;

/**
 * One statement at a time, so a footer can't change what a sentence says.
 * A line starting in lower case continues the one before (wrapped text).
 */
function sentences(text: string): string[] {
  return text
    .replace(/\n[ \t]*(?=[a-z])/g, " ")
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function pickupDay(s: string, emailDate: ISODate | null): ISODate | null {
  const stated = parseLooseDate(s);
  // An earlier date in the sentence is the order's, not the pickup's.
  if (stated && (!emailDate || stated >= emailDate)) return stated;
  if (!emailDate) return null;
  if (/\btomorrow\b/i.test(s)) return addDaysISO(emailDate, 1);
  return /\btoday\b/i.test(s) || OUT_FOR_PICKUP.test(s) ? emailDate : null;
}

/**
 * Null when the email says the refund itself moved, or says nothing about
 * the request or pickup: then it's handled by its type, as before.
 */
export function readReturnProgress(
  subject: string,
  body: string,
  emailDate: ISODate | null,
): ReturnProgress | null {
  const said = sentences(`${subject}\n${body.slice(0, 3000)}`).filter(
    (s) => !NOT_YET.test(s),
  );
  const find = (re: RegExp) => said.find((s) => re.test(s));

  if (REFUND_MOVED.some(find)) return null;
  if (find(PICKED_UP)) return { step: "picked_up" };
  const pickup = find(OUT_FOR_PICKUP) ?? find(PICKUP_SCHEDULED);
  if (pickup)
    return { step: "pickup_scheduled", on: pickupDay(pickup, emailDate) };
  return find(REQUESTED) ? { step: "requested" } : null;
}

const ARRIVED = "(?:credited|completed|received|deposited|successful)";
/** Wording about money still on its way; removed before looking for ARRIVED. */
const STILL_COMING = [
  // "will be credited", "should be received", "expected to be credited"
  new RegExp(
    `\\b(?:will|shall|should|would|may|might|can|to be)\\b[^\\n]{0,40}?\\b${ARRIVED}\\b`,
    "gi",
  ),
  // "credited within 5 days", but not "has been credited … in 5 days"
  new RegExp(
    `(?<!\\b(?:been|was|successfully)\\s)\\b${ARRIVED}\\b[^\\n]{0,40}\\b(?:within|in)\\s+\\d`,
    "gi",
  ),
];
const REFUND_ARRIVED = new RegExp(
  `\\brefund\\b[^\\n]{0,60}\\b${ARRIVED}\\b|\\b(?:credited|deposited)\\b[^\\n]{0,40}\\b(?:account|card|wallet|upi)\\b`,
  "i",
);

/**
 * "Refund credited / completed / received": the money arrived. "Initiated
 * and will be credited in 5 days" hasn't: that refund has only started.
 */
export function isRefundCompleted(subject: string, body: string): boolean {
  return sentences(`${subject}\n${body.slice(0, 3000)}`)
    .filter((s) => !/\b(?:once|if|until|unless|as soon as)\b/i.test(s))
    .map((s) => STILL_COMING.reduce((t, re) => t.replace(re, " "), s))
    .some((s) => REFUND_ARRIVED.test(s));
}
