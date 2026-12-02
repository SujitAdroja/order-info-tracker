import { reencrypt } from "./crypto";

/**
 * Changing DATA_ENCRYPTION_KEY: every encrypted column, and how to move one
 * value to the new key. Used by scripts/rotate-encryption-key.ts. Relative
 * imports: the script runs outside Next's path aliases.
 */
export const ENCRYPTED_COLUMNS = [
  {
    table: "email_connections",
    columns: ["encrypted_access_token", "encrypted_refresh_token"],
  },
  { table: "inbound_emails", columns: ["raw_encrypted", "review_data"] },
] as const;

export type RotationOutcome = "current" | "reencrypted" | "unreadable";

/** One value: already on the new key, moved to it, or opened by neither key. */
export function rotateValue(
  payload: Buffer,
  current: string,
  previous: string,
): { outcome: RotationOutcome; value: Buffer | null } {
  try {
    const next = reencrypt(payload, current, previous);
    return next
      ? { outcome: "reencrypted", value: next }
      : { outcome: "current", value: null };
  } catch {
    return { outcome: "unreadable", value: null };
  }
}

/** Sanity check before touching anything: the new key must be a real key. */
export function checkKeys(current?: string, previous?: string): string[] {
  const problems: string[] = [];
  for (const [name, k] of [
    ["DATA_ENCRYPTION_KEY", current],
    ["DATA_ENCRYPTION_KEY_PREVIOUS", previous],
  ] as const) {
    if (!k) problems.push(`${name} is not set`);
    else if (Buffer.from(k, "base64").length !== 32)
      problems.push(`${name} must be 32 bytes, base64-encoded`);
  }
  if (current && previous && current === previous)
    problems.push("the new and previous keys are the same");
  return problems;
}
