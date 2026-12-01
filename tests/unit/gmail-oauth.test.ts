import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/env";
import {
  accountFromIdToken,
  buildAuthorizeUrl,
  checkState,
  createPkce,
  exchangeCode,
  GMAIL_READONLY_SCOPE,
  GoogleOAuthError,
  hasGmailScope,
  newOAuthState,
  refreshAccessToken,
  revokeToken,
  sealState,
  STATE_TTL_MS,
  type OAuthConfig,
} from "@/lib/email-connections/gmail/oauth";

const KEY = Buffer.alloc(32, 9).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 8).toString("base64");
const cfg: OAuthConfig = {
  clientId: "client-123.apps.example",
  clientSecret: "secret-xyz",
  authorizeUrl: "https://accounts.example/o/oauth2/v2/auth",
  tokenBaseUrl: "https://oauth2.example",
};
const REDIRECT = "http://localhost:3000/api/email-connections/gmail/callback";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const idToken = (claims: Record<string, unknown>) =>
  [
    Buffer.from('{"alg":"RS256"}').toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "sig",
  ].join(".");

describe("PKCE", () => {
  it("challenge is the base64url SHA-256 of the verifier", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(challenge).toBe(
      createHash("sha256").update(verifier).digest("base64url"),
    );
    expect(createPkce().verifier).not.toBe(verifier);
  });
});

describe("OAuth state cookie", () => {
  const now = 1_800_000_000_000;
  const { state } = newOAuthState("user-1", REDIRECT, now);
  const cookie = sealState(state, KEY);

  it("accepts the same state, user and time window", () => {
    const r = checkState(cookie, state.state, "user-1", KEY, now + 1000);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.verifier).toBe(state.verifier);
      expect(r.state.redirectUri).toBe(REDIRECT);
    }
  });

  it("keeps the verifier out of the cookie in readable form", () => {
    expect(Buffer.from(cookie, "base64url").toString("latin1")).not.toContain(
      state.verifier,
    );
  });

  it("rejects a missing cookie or state", () => {
    expect(checkState(undefined, state.state, "user-1", KEY, now)).toEqual({
      ok: false,
      code: "state_missing",
    });
    expect(checkState(cookie, null, "user-1", KEY, now)).toEqual({
      ok: false,
      code: "state_missing",
    });
  });

  it("rejects a different state, another user, or a tampered cookie", () => {
    expect(checkState(cookie, "forged", "user-1", KEY, now).ok).toBe(false);
    expect(checkState(cookie, state.state, "user-2", KEY, now).ok).toBe(false);
    expect(checkState(cookie, state.state, "user-1", OTHER_KEY, now)).toEqual({
      ok: false,
      code: "state_invalid",
    });
    const tampered = Buffer.from(cookie, "base64url");
    tampered[tampered.length - 1] ^= 1;
    expect(
      checkState(
        tampered.toString("base64url"),
        state.state,
        "user-1",
        KEY,
        now,
      ).ok,
    ).toBe(false);
  });

  it("expires after 10 minutes", () => {
    expect(
      checkState(cookie, state.state, "user-1", KEY, now + STATE_TTL_MS + 1),
    ).toEqual({ ok: false, code: "state_expired" });
  });
});

describe("buildAuthorizeUrl", () => {
  it("asks for read-only Gmail, offline access, PKCE and consent", () => {
    const url = new URL(
      buildAuthorizeUrl(cfg, {
        redirectUri: REDIRECT,
        state: "st",
        challenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe(cfg.authorizeUrl);
    const q = url.searchParams;
    expect(q.get("client_id")).toBe(cfg.clientId);
    expect(q.get("redirect_uri")).toBe(REDIRECT);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("scope")!.split(" ")).toEqual([
      "openid",
      "email",
      GMAIL_READONLY_SCOPE,
    ]);
    expect(q.get("access_type")).toBe("offline");
    expect(q.get("prompt")).toContain("consent");
    expect(q.get("state")).toBe("st");
    expect(q.get("code_challenge")).toBe("ch");
    expect(q.get("code_challenge_method")).toBe("S256");
    // Never the client secret in a browser URL.
    expect(url.toString()).not.toContain(cfg.clientSecret);
  });
});

describe("token exchange and refresh", () => {
  it("exchanges the code with the verifier and reads the token set", async () => {
    const fetchMock = vi.fn(
      async (_url: URL | RequestInfo, init?: RequestInit) => {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get("grant_type")).toBe("authorization_code");
        expect(body.get("code")).toBe("the-code");
        expect(body.get("code_verifier")).toBe("the-verifier");
        expect(body.get("redirect_uri")).toBe(REDIRECT);
        expect(body.get("client_secret")).toBe(cfg.clientSecret);
        return json(200, {
          access_token: "at",
          refresh_token: "rt",
          expires_in: 3599,
          scope: `openid ${GMAIL_READONLY_SCOPE} email`,
          id_token: "x.y.z",
        });
      },
    );
    const t = await exchangeCode(
      cfg,
      { code: "the-code", verifier: "the-verifier", redirectUri: REDIRECT },
      fetchMock as unknown as typeof fetch,
      1000,
    );
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://oauth2.example/token",
    );
    expect(t).toEqual({
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: new Date(1000 + 3599_000),
      scopes: ["openid", GMAIL_READONLY_SCOPE, "email"],
      idToken: "x.y.z",
    });
  });

  it("reports a used or invalid code as invalid_grant", async () => {
    const f = async () => json(400, { error: "invalid_grant" });
    await expect(
      exchangeCode(
        cfg,
        { code: "c", verifier: "v", redirectUri: REDIRECT },
        f as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "invalid_grant", retryable: false });
  });

  it("marks Google outages and network errors as retryable", async () => {
    const down = async () => json(503, { error: "backend" });
    await expect(
      refreshAccessToken(cfg, "rt", down as unknown as typeof fetch),
    ).rejects.toMatchObject({ code: "refresh_failed", retryable: true });
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(
      refreshAccessToken(cfg, "rt", offline as unknown as typeof fetch),
    ).rejects.toMatchObject({ code: "network", retryable: true });
  });

  it("a revoked refresh token is invalid_grant (connection must reconnect)", async () => {
    const f = async () =>
      json(400, { error: "invalid_grant", error_description: "revoked" });
    const err = await refreshAccessToken(
      cfg,
      "rt",
      f as unknown as typeof fetch,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleOAuthError);
    expect(err.code).toBe("invalid_grant");
    // Google's description is never carried into our error.
    expect(err.message).toBe("invalid_grant");
  });

  it("refresh keeps no refresh token when Google doesn't rotate it", async () => {
    const f = async () => json(200, { access_token: "at2", expires_in: 60 });
    const t = await refreshAccessToken(
      cfg,
      "rt",
      f as unknown as typeof fetch,
      0,
    );
    expect(t.accessToken).toBe("at2");
    expect(t.refreshToken).toBeNull();
  });

  it("rejects a response without an access token", async () => {
    const f = async () => json(200, { token_type: "Bearer" });
    await expect(
      refreshAccessToken(cfg, "rt", f as unknown as typeof fetch),
    ).rejects.toMatchObject({ code: "bad_response" });
  });
});

describe("revokeToken", () => {
  it("is best effort: false when Google can't be reached", async () => {
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    expect(
      await revokeToken(cfg, "rt", offline as unknown as typeof fetch),
    ).toBe(false);
    const ok = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await revokeToken(cfg, "rt", ok as unknown as typeof fetch)).toBe(
      true,
    );
  });
});

describe("accountFromIdToken", () => {
  const good = {
    iss: "https://accounts.google.com",
    aud: cfg.clientId,
    sub: "1234567890",
    email: "Shopper@Example.test",
  };

  it("reads the Google account id and email (lower-cased)", () => {
    expect(accountFromIdToken(idToken(good), cfg.clientId)).toEqual({
      sub: "1234567890",
      email: "shopper@example.test",
    });
  });

  it("rejects another app's token, another issuer, or a missing token", () => {
    for (const bad of [
      { ...good, aud: "someone-else" },
      { ...good, iss: "https://evil.example" },
      { ...good, sub: undefined },
    ]) {
      expect(() => accountFromIdToken(idToken(bad), cfg.clientId)).toThrow(
        GoogleOAuthError,
      );
    }
    expect(() => accountFromIdToken(null, cfg.clientId)).toThrow(
      /id_token_missing/,
    );
    expect(() => accountFromIdToken("a.@@@.c", cfg.clientId)).toThrow(
      GoogleOAuthError,
    );
  });
});

describe("hasGmailScope", () => {
  it("needs the read-only Gmail scope to have been granted", () => {
    expect(hasGmailScope(["openid", "email"])).toBe(false);
    expect(hasGmailScope(["openid", GMAIL_READONLY_SCOPE])).toBe(true);
  });
});

describe("env: Gmail OAuth client", () => {
  const base = {
    DATABASE_URL: "postgres://u:p@localhost:5432/db",
    AUTH_SECRET: "x".repeat(32),
  };
  it("is optional, with Google's real endpoints by default", () => {
    const e = parseEnv(base);
    expect(e.GMAIL_OAUTH_CLIENT_ID).toBeUndefined();
    expect(e.GOOGLE_OAUTH_BASE_URL).toBe("https://oauth2.googleapis.com");
    expect(e.GMAIL_API_BASE_URL).toBe("https://gmail.googleapis.com");
    expect(e.GOOGLE_OAUTH_AUTHORIZE_URL).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
  });
  it("needs both the client id and secret, or neither", () => {
    expect(() => parseEnv({ ...base, GMAIL_OAUTH_CLIENT_ID: "id" })).toThrow(
      /GMAIL_OAUTH_CLIENT_ID/,
    );
    expect(
      parseEnv({
        ...base,
        GMAIL_OAUTH_CLIENT_ID: "id",
        GMAIL_OAUTH_CLIENT_SECRET: "s",
      }).GMAIL_OAUTH_CLIENT_SECRET,
    ).toBe("s");
  });
});
