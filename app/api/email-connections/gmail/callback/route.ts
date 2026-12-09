import { cookies } from "next/headers";
import { connection } from "next/server";
import {
  oauthConfig,
  saveConnection,
} from "@/lib/email-connections/connections";
import {
  accountFromIdToken,
  checkState,
  exchangeCode,
  GoogleOAuthError,
  hasGmailScope,
  revokeToken,
  STATE_COOKIE,
} from "@/lib/email-connections/gmail/oauth";
import { env, gmailImportEnabled } from "@/lib/env";
import { getCurrentUserOrNull } from "@/lib/session";

/**
 * Google sends the user back here. Every outcome lands on Settings →
 * Connected email with a short `gmail=` result; nothing sensitive in the URL.
 */
export async function GET(request: Request) {
  await connection(); // request time only: the build must not read settings
  if (!gmailImportEnabled())
    return Response.json({ error: "not_found" }, { status: 404 });
  const url = new URL(request.url);
  const done = (result: string) => {
    const to = new URL("/settings/email", request.url);
    to.searchParams.set("gmail", result);
    return Response.redirect(to, 303);
  };

  const user = await getCurrentUserOrNull();
  if (!user) return Response.redirect(new URL("/login", request.url), 303);

  const jar = await cookies();
  const cookie = jar.get(STATE_COOKIE)?.value;
  jar.delete({ name: STATE_COOKIE, path: "/api/email-connections/gmail" });

  const checked = checkState(
    cookie,
    url.searchParams.get("state"),
    user.id,
    env().DATA_ENCRYPTION_KEY!,
  );
  if (!checked.ok) return done("state_error");

  // The user said no, or Google reported a problem.
  if (url.searchParams.get("error")) {
    return done(
      url.searchParams.get("error") === "access_denied" ? "denied" : "error",
    );
  }
  const code = url.searchParams.get("code");
  if (!code) return done("error");

  const cfg = oauthConfig();
  try {
    const tokens = await exchangeCode(cfg, {
      code,
      verifier: checked.state.verifier,
      redirectUri: checked.state.redirectUri,
    });
    // Google lets people untick the Gmail box on the consent screen.
    if (!hasGmailScope(tokens.scopes)) {
      await revokeToken(cfg, tokens.refreshToken ?? tokens.accessToken);
      return done("scope_missing");
    }
    const account = accountFromIdToken(tokens.idToken, cfg.clientId);
    const saved = await saveConnection(user.id, account, tokens);
    if (saved.kind === "other_account") {
      // Don't keep a grant we won't use.
      await revokeToken(cfg, tokens.refreshToken ?? tokens.accessToken);
      return done("other_account");
    }
    return done("connected");
  } catch (error) {
    console.warn(
      "[gmail] connect failed:",
      error instanceof GoogleOAuthError ? error.code : "unexpected",
    );
    return done("error");
  }
}
