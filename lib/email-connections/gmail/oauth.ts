import { createHash, randomBytes } from "node:crypto";
import { decrypt, encrypt, safeEqual } from "@/lib/crypto";

/**
 * Google OAuth for Gmail (authorization code + PKCE), with plain `fetch`.
 * Separate from Google sign-in: only this flow asks for mailbox access.
 *
 * Privacy: errors carry a short code only, never tokens or Google's message.
 */

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SCOPES = ["openid", "email", GMAIL_READONLY_SCOPE] as const;

export const STATE_COOKIE = "kt_gmail_oauth";
export const CALLBACK_PATH = "/api/email-connections/gmail/callback";
export const STATE_TTL_MS = 10 * 60 * 1000;

export type FetchLike = typeof fetch;

export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenBaseUrl: string;
};

export class GoogleOAuthError extends Error {
  constructor(
    /** access_denied | invalid_grant | token_exchange_failed | network | bad_response | … */
    public code: string,
    public retryable = false,
  ) {
    super(code);
  }
}

const b64url = (buf: Buffer) => buf.toString("base64url");

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** What we remember between the redirect to Google and the callback. */
export type OAuthState = {
  state: string;
  verifier: string;
  userId: string;
  redirectUri: string;
  expiresAt: number;
};

export function newOAuthState(
  userId: string,
  redirectUri: string,
  now = Date.now(),
): { state: OAuthState; challenge: string } {
  const { verifier, challenge } = createPkce();
  return {
    state: {
      state: b64url(randomBytes(24)),
      verifier,
      userId,
      redirectUri,
      expiresAt: now + STATE_TTL_MS,
    },
    challenge,
  };
}

/** Encrypted (and so tamper-proof) cookie value. */
export function sealState(s: OAuthState, key: string): string {
  return b64url(encrypt(JSON.stringify(s), key));
}

export type StateCheck =
  | { ok: true; state: OAuthState }
  | { ok: false; code: "state_missing" | "state_invalid" | "state_expired" };

/** Checks the callback against the cookie: same state, same user, in time. */
export function checkState(
  cookie: string | undefined,
  returnedState: string | null,
  userId: string,
  key: string,
  now = Date.now(),
): StateCheck {
  if (!cookie || !returnedState) return { ok: false, code: "state_missing" };
  let s: OAuthState;
  try {
    s = JSON.parse(
      decrypt(Buffer.from(cookie, "base64url"), key).toString("utf8"),
    ) as OAuthState;
  } catch {
    return { ok: false, code: "state_invalid" };
  }
  if (!safeEqual(s.state, returnedState) || s.userId !== userId)
    return { ok: false, code: "state_invalid" };
  if (now > s.expiresAt) return { ok: false, code: "state_expired" };
  return { ok: true, state: s };
}

export function buildAuthorizeUrl(
  cfg: Pick<OAuthConfig, "clientId" | "authorizeUrl">,
  p: { redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(cfg.authorizeUrl);
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    // A refresh token, so imports can run in the background.
    access_type: "offline",
    // Always show consent, so Google returns a refresh token every time.
    prompt: "consent select_account",
    include_granted_scopes: "false",
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export type TokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  scopes: string[];
  idToken: string | null;
};

async function postToken(
  cfg: OAuthConfig,
  body: Record<string, string>,
  fetchImpl: FetchLike,
  failCode: string,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(new URL("/token", cfg.tokenBaseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        ...body,
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new GoogleOAuthError("network", true);
  }
  const json = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!res.ok || !json) {
    // invalid_grant = the code or refresh token is no longer valid.
    if (json?.error === "invalid_grant")
      throw new GoogleOAuthError("invalid_grant");
    throw new GoogleOAuthError(failCode, res.status >= 500);
  }
  return json;
}

function toTokenSet(json: Record<string, unknown>, now: number): TokenSet {
  if (typeof json.access_token !== "string")
    throw new GoogleOAuthError("bad_response");
  const expiresIn =
    typeof json.expires_in === "number" ? json.expires_in : 3600;
  return {
    accessToken: json.access_token,
    refreshToken:
      typeof json.refresh_token === "string" ? json.refresh_token : null,
    expiresAt: new Date(now + expiresIn * 1000),
    scopes: typeof json.scope === "string" ? json.scope.split(" ") : [],
    idToken: typeof json.id_token === "string" ? json.id_token : null,
  };
}

export async function exchangeCode(
  cfg: OAuthConfig,
  p: { code: string; verifier: string; redirectUri: string },
  fetchImpl: FetchLike = fetch,
  now = Date.now(),
): Promise<TokenSet> {
  const json = await postToken(
    cfg,
    {
      grant_type: "authorization_code",
      code: p.code,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
    },
    fetchImpl,
    "token_exchange_failed",
  );
  return toTokenSet(json, now);
}

export async function refreshAccessToken(
  cfg: OAuthConfig,
  refreshToken: string,
  fetchImpl: FetchLike = fetch,
  now = Date.now(),
): Promise<TokenSet> {
  const json = await postToken(
    cfg,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    fetchImpl,
    "refresh_failed",
  );
  return toTokenSet(json, now);
}

/** Best effort: Google forgets the grant (a refresh token revokes all of it). */
export async function revokeToken(
  cfg: Pick<OAuthConfig, "tokenBaseUrl">,
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  try {
    const res = await fetchImpl(new URL("/revoke", cfg.tokenBaseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export type GoogleAccount = { sub: string; email: string };

/**
 * Reads the account from the id_token. It came straight from Google's token
 * endpoint over TLS, so the signature needn't be re-checked (Google's
 * guidance); the audience and issuer still must match.
 */
export function accountFromIdToken(
  idToken: string | null,
  clientId: string,
): GoogleAccount {
  const payload = idToken?.split(".")[1];
  if (!payload) throw new GoogleOAuthError("id_token_missing");
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new GoogleOAuthError("id_token_invalid");
  }
  const aud = claims.aud;
  const audOk = Array.isArray(aud) ? aud.includes(clientId) : aud === clientId;
  const issOk =
    claims.iss === "https://accounts.google.com" ||
    claims.iss === "accounts.google.com";
  if (
    !audOk ||
    !issOk ||
    typeof claims.sub !== "string" ||
    typeof claims.email !== "string"
  ) {
    throw new GoogleOAuthError("id_token_invalid");
  }
  return { sub: claims.sub, email: claims.email.toLowerCase() };
}

export function hasGmailScope(scopes: string[]): boolean {
  return scopes.includes(GMAIL_READONLY_SCOPE);
}
