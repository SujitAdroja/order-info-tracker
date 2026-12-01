// Local stand-in for Google OAuth (and, later, the Gmail API) during e2e runs.
// Tests choose what the next consent does with POST /__control, then the app
// runs its real OAuth flow (PKCE, state, code exchange) against this server.
// SYNTHETIC accounts only.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.MOCK_GOOGLE_PORT ?? 3198);
export const CLIENT_ID = "e2e-gmail-client.apps.example";

let next = { deny: false, dropGmailScope: false, account: null };
const codes = new Map(); // code → { challenge, account, scope, redirectUri }
const refreshTokens = new Map(); // refresh token → account
const revoked = new Set();

const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
const rand = () => randomBytes(12).toString("hex");
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

function tokens(account, scope, withRefresh) {
  const out = {
    access_token: `at-${rand()}`,
    expires_in: 3599,
    token_type: "Bearer",
    scope,
    id_token: [
      b64url({ alg: "none" }),
      b64url({
        iss: "https://accounts.google.com",
        aud: CLIENT_ID,
        sub: account.sub,
        email: account.email,
        email_verified: true,
      }),
      "sig",
    ].join("."),
  };
  if (withRefresh) {
    out.refresh_token = `rt-${rand()}`;
    refreshTokens.set(out.refresh_token, account);
  }
  return out;
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (url.pathname === "/") return send(res, 200, { ok: true });

    if (req.method === "POST" && url.pathname === "/__control") {
      next = { deny: false, dropGmailScope: false, account: null };
      Object.assign(next, JSON.parse((await readBody(req)) || "{}"));
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/__revoked")
      return send(res, 200, [...revoked]);

    // Consent screen: answers at once with what /__control asked for.
    if (req.method === "GET" && url.pathname === "/o/oauth2/v2/auth") {
      const q = url.searchParams;
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("state", q.get("state") ?? "");
      if (next.deny || !next.account || q.get("client_id") !== CLIENT_ID) {
        back.searchParams.set("error", "access_denied");
      } else {
        const code = `code-${rand()}`;
        const scopes = (q.get("scope") ?? "")
          .split(" ")
          .filter((s) => !(next.dropGmailScope && s === GMAIL));
        codes.set(code, {
          challenge: q.get("code_challenge"),
          method: q.get("code_challenge_method"),
          account: next.account,
          scope: scopes.join(" "),
          redirectUri: q.get("redirect_uri"),
        });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }

    if (req.method === "POST" && url.pathname === "/token") {
      const p = new URLSearchParams(await readBody(req));
      if (p.get("client_id") !== CLIENT_ID || !p.get("client_secret"))
        return send(res, 401, { error: "invalid_client" });
      if (p.get("grant_type") === "authorization_code") {
        const c = codes.get(p.get("code"));
        codes.delete(p.get("code")); // single use
        const verifier = p.get("code_verifier") ?? "";
        const ok =
          c &&
          c.method === "S256" &&
          c.redirectUri === p.get("redirect_uri") &&
          createHash("sha256").update(verifier).digest("base64url") ===
            c.challenge;
        if (!ok) return send(res, 400, { error: "invalid_grant" });
        return send(res, 200, tokens(c.account, c.scope, true));
      }
      if (p.get("grant_type") === "refresh_token") {
        const rt = p.get("refresh_token");
        const account = refreshTokens.get(rt);
        if (!account || revoked.has(rt))
          return send(res, 400, { error: "invalid_grant" });
        return send(res, 200, tokens(account, `openid email ${GMAIL}`, false));
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }

    if (req.method === "POST" && url.pathname === "/revoke") {
      const token = new URLSearchParams(await readBody(req)).get("token");
      if (token) revoked.add(token);
      return send(res, 200, {});
    }

    send(res, 404, { error: "not_found" });
  })
  .listen(PORT);
