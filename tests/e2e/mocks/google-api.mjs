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
const accessTokens = new Map(); // access token → account
// Gmail mailboxes by account sub: [{ id, internalDate, from, to, subject, date, html, text }]
const mailboxes = new Map();
const pageSizes = new Map();
// Gmail answers 429 to this many API calls next (per account).
const throttles = new Map();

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
  accessTokens.set(out.access_token, account);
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
    // Seed a Gmail mailbox: { sub, messages: [...], pageSize? }.
    if (req.method === "POST" && url.pathname === "/__gmail/mailbox") {
      const body = JSON.parse((await readBody(req)) || "{}");
      mailboxes.set(body.sub, body.messages ?? []);
      pageSizes.set(body.sub, body.pageSize ?? null);
      throttles.set(body.sub, body.throttle ?? 0);
      return send(res, 200, { ok: true });
    }
    // Add a message later (arrives "during" an import).
    if (req.method === "POST" && url.pathname === "/__gmail/add") {
      const body = JSON.parse((await readBody(req)) || "{}");
      mailboxes.get(body.sub)?.push(body.message);
      return send(res, 200, { ok: true });
    }
    // The user removes the app's access at Google: every token stops working.
    if (req.method === "POST" && url.pathname === "/__gmail/revoke-account") {
      const { sub } = JSON.parse((await readBody(req)) || "{}");
      for (const [t, a] of accessTokens) if (a.sub === sub) revoked.add(t);
      for (const [t, a] of refreshTokens) if (a.sub === sub) revoked.add(t);
      return send(res, 200, { ok: true });
    }

    // Gmail API (read-only subset): profile, messages.list / get.
    if (url.pathname.startsWith("/gmail/v1/users/me/")) {
      const token = String(req.headers.authorization ?? "").replace(
        /^Bearer\s+/,
        "",
      );
      const account = accessTokens.get(token);
      if (!account || revoked.has(token))
        return send(res, 401, { error: { code: 401 } });
      const box = mailboxes.get(account.sub) ?? [];
      const left = throttles.get(account.sub) ?? 0;
      if (left > 0) {
        throttles.set(account.sub, left - 1);
        return send(res, 429, { error: { code: 429 } });
      }
      const rest = url.pathname.slice("/gmail/v1/users/me/".length);
      // Messages without a historyId were there before the checkpoint (1000).
      const historyOf = (m) => m.historyId ?? 1000;
      const newest = Math.max(1000, ...box.map(historyOf));
      if (rest === "profile")
        // `afterCheckpoint` messages arrive just after an import's start.
        return send(res, 200, {
          emailAddress: account.email,
          historyId: String(
            Math.max(
              1000,
              ...box.filter((m) => !m.afterCheckpoint).map(historyOf),
            ),
          ),
        });
      if (rest === "history") {
        const start = Number(url.searchParams.get("startHistoryId"));
        if (start < 500) return send(res, 404, { error: { code: 404 } }); // forgotten
        const added = box.filter((m) => historyOf(m) > start);
        return send(res, 200, {
          history: added.map((m) => ({
            id: String(historyOf(m)),
            messagesAdded: [{ message: { id: m.id, threadId: m.id } }],
          })),
          historyId: String(newest),
        });
      }
      if (rest === "messages") {
        const q = url.searchParams.get("q") ?? "";
        const after = Number(q.match(/after:(\d+)/)?.[1] ?? 0) * 1000;
        const words = (q.match(/subject:\(([^)]*)\)/)?.[1] ?? "")
          .split(" OR ")
          .map((w) => w.replace(/"/g, "").toLowerCase())
          .filter(Boolean);
        const matches = box
          // Not in Gmail's search index yet (arrived moments ago).
          .filter((m) => !m.hiddenFromSearch)
          .filter((m) => m.internalDate > after)
          .filter((m) => words.some((w) => m.subject.toLowerCase().includes(w)))
          .sort((a, b) => b.internalDate - a.internalDate); // newest first, like Gmail
        const size =
          pageSizes.get(account.sub) ??
          Number(url.searchParams.get("maxResults") ?? 100);
        const start = Number(url.searchParams.get("pageToken") ?? 0);
        const page = matches.slice(start, start + size);
        return send(res, 200, {
          messages: page.map((m) => ({ id: m.id, threadId: m.id })),
          ...(start + size < matches.length
            ? { nextPageToken: String(start + size) }
            : {}),
          resultSizeEstimate: matches.length,
        });
      }
      const one = rest.match(/^messages\/([^/]+)$/);
      if (one) {
        const m = box.find((x) => x.id === one[1]);
        if (!m) return send(res, 404, { error: { code: 404 } });
        if (url.searchParams.get("format") === "minimal")
          return send(res, 200, {
            id: m.id,
            internalDate: String(m.internalDate),
          });
        if (url.searchParams.get("format") === "metadata")
          return send(res, 200, {
            id: m.id,
            internalDate: String(m.internalDate),
            labelIds: m.labelIds ?? ["INBOX"],
            payload: { headers: [{ name: "Subject", value: m.subject }] },
          });
        const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
        return send(res, 200, {
          id: m.id,
          threadId: m.id,
          internalDate: String(m.internalDate),
          payload: {
            mimeType: "multipart/alternative",
            headers: [
              { name: "From", value: m.from },
              { name: "To", value: m.to ?? account.email },
              { name: "Subject", value: m.subject },
              { name: "Date", value: m.date },
            ],
            parts: [
              ...(m.text
                ? [{ mimeType: "text/plain", body: { data: b64(m.text) } }]
                : []),
              ...(m.html
                ? [{ mimeType: "text/html", body: { data: b64(m.html) } }]
                : []),
            ],
          },
        });
      }
      return send(res, 404, { error: { code: 404 } });
    }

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
