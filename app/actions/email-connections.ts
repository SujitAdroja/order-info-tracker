"use server";

import { refresh } from "next/cache";
import { disconnect } from "@/lib/email-connections/connections";
import { getCurrentUser } from "@/lib/session";

export type ConnectionActionResult =
  { ok: true } | { ok: false; error: string };

/** Settings → Connected email → Disconnect. Imported orders stay. */
export async function disconnectGmailAction(): Promise<ConnectionActionResult> {
  const user = await getCurrentUser();
  const done = await disconnect(user.id);
  if (!done) return { ok: false, error: "No Gmail account is connected." };
  refresh();
  return { ok: true };
}
