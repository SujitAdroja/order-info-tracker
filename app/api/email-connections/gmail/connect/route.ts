import { connection } from "next/server";
import { cookies } from "next/headers";
import {
  getConnection,
  oauthConfig,
} from "@/lib/email-connections/connections";
import {
  buildAuthorizeUrl,
  CALLBACK_PATH,
  newOAuthState,
  sealState,
  STATE_COOKIE,
  STATE_TTL_MS,
} from "@/lib/email-connections/gmail/oauth";
import { env, gmailImportEnabled } from "@/lib/env";
import { getCurrentUserOrNull } from "@/lib/session";

/** Starts Gmail consent: PKCE + state in an encrypted cookie, then Google. */
export async function GET(request: Request) {
  await connection(); // request time only: the build must not read settings
  if (!gmailImportEnabled())
    return Response.json({ error: "not_found" }, { status: 404 });
  const user = await getCurrentUserOrNull();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const settings = new URL("/settings/email", request.url);
  // One mailbox per user: disconnecting comes first (never a silent swap).
  // An expired or revoked one may reconnect (the callback checks it's the
  // same Google account).
  if ((await getConnection(user.id))?.status === "connected") {
    settings.searchParams.set("gmail", "already_connected");
    return Response.redirect(settings, 303);
  }

  const redirectUri = new URL(CALLBACK_PATH, request.url).toString();
  const { state, challenge } = newOAuthState(user.id, redirectUri);
  const jar = await cookies();
  jar.set(STATE_COOKIE, sealState(state, env().DATA_ENCRYPTION_KEY!), {
    httpOnly: true,
    secure: env().NODE_ENV === "production",
    sameSite: "lax", // sent on Google's top-level redirect back to us
    path: "/api/email-connections/gmail",
    maxAge: STATE_TTL_MS / 1000,
  });

  return Response.redirect(
    buildAuthorizeUrl(oauthConfig(), {
      redirectUri,
      state: state.state,
      challenge,
    }),
    303,
  );
}
