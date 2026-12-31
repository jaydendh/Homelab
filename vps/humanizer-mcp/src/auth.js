// The sign-in for Claude: a small OAuth server for one client and one person.
// Cloudflare Access asks who I am on /authorize. Everything else needs a token from here.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { InvalidGrantError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

const MINUTE = 60_000;
const CODE_TIME = 5 * MINUTE;
const ACCESS_TIME = 60 * MINUTE;
const REFRESH_TIME = 30 * 24 * 60 * MINUTE;
// Claude can ask twice when an answer gets lost. Later than this, an old token is a copied one.
const REPEAT_TIME = MINUTE;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

const newToken = () => randomBytes(32).toString("base64url");
const hash = (token) => createHash("sha256").update(token).digest("base64url");

/** Checks Cloudflare's signature, so a mistake in its settings can't leave the approval page open. */
export function accessCheck({ team, aud, email }, keys) {
  if (!/^[a-z0-9-]+$/i.test(team)) throw new Error("ACCESS_TEAM should be only the name in front of .cloudflareaccess.com");
  if (!aud || !email) throw new Error("ACCESS_AUD and ACCESS_EMAIL are needed");
  const issuer = `https://${team.toLowerCase()}.cloudflareaccess.com`;
  const signers = keys ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async (req) => {
    const header = req.headers["cf-access-jwt-assertion"];
    if (typeof header !== "string") return false;
    try {
      const { payload } = await jwtVerify(header, signers, { issuer, audience: aud, algorithms: ["RS256"], requiredClaims: ["exp"] });
      return typeof payload.email === "string" && payload.email.toLowerCase() === email.toLowerCase();
    } catch {
      return false;
    }
  };
}

function openStore(path) {
  let data = { access: {}, refresh: {} };
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error("the file with the sign-ins can't be read");
  }
  const save = () => {
    writeFileSync(`${path}.new`, JSON.stringify(data), { mode: 0o600 });
    renameSync(`${path}.new`, path);
  };
  return { data, save };
}

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
};
const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><style>body{font:1.1rem/1.5 system-ui;max-width:30rem;margin:15vh auto;padding:0 1rem}button{font:inherit;padding:.6rem 1.2rem}</style>
<h1>${title}</h1>${body}</html>`;
const say = (res, status, title, text) => res.status(status).set(HEADERS).send(page(title, `<p>${text}</p>`));

export function createProvider({ client, resource, isMe, storePath, clock = Date.now }) {
  const registered = { client_id: client.id, client_secret: client.secret, redirect_uris: [CALLBACK], client_name: "Claude" };
  const { data, save } = openStore(storePath);
  const waiting = new Map(); // approval pages that are open
  const codes = new Map();

  function tidy() {
    for (const map of [waiting, codes]) for (const [k, v] of map) if (v.ends <= clock()) map.delete(k);
    for (const list of [data.access, data.refresh]) for (const k in list) if (list[k].ends <= clock()) delete list[k];
  }
  const checkResource = (asked) => {
    if (asked && String(asked) !== resource) throw new InvalidTargetError("This sign-in is for another address");
  };

  function issue(family) {
    tidy();
    const access = newToken();
    const refresh = newToken();
    data.access[hash(access)] = { family, ends: clock() + ACCESS_TIME };
    data.refresh[hash(refresh)] = { family, ends: clock() + REFRESH_TIME };
    save();
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TIME / 1000, refresh_token: refresh };
  }
  function endFamily(family) {
    for (const list of [data.access, data.refresh]) for (const k in list) if (list[k].family === family) delete list[k];
    save();
  }
  function readCode(code) {
    const found = codes.get(hash(code));
    if (!found || found.ends <= clock()) throw new InvalidGrantError("This code is not valid any more");
    return found;
  }

  /** The code was used before, so somebody may have copied it. */
  function refuseUsed(found) {
    endFamily(found.usedBy);
    throw new InvalidGrantError("This code was used before");
  }

  const provider = {
    clientsStore: { getClient: (id) => (id === client.id ? { ...registered } : undefined) },

    async authorize(_client, params, res) {
      if (!(await isMe(res.req))) return void say(res, 403, "Not signed in", "Cloudflare's sign-in is missing or not set up.");
      checkResource(params.resource);
      tidy();
      const request = newToken();
      waiting.set(request, { ...params, ends: clock() + CODE_TIME });
      res.status(200).set(HEADERS).send(page("Connect Claude?", `<p>Claude (at <b>claude.ai</b>) wants to use the document rewriter. It can send text to humanizeai.pro and use up words of the plan.</p>
<form method="post" action="/authorize/approve"><input type="hidden" name="request" value="${request}"><button>Approve</button></form>
<p>Not started by me? Close this page.</p>`));
    },

    async challengeForAuthorizationCode(_client, code) {
      return readCode(code).codeChallenge;
    },

    async exchangeAuthorizationCode(_client, code, _verifier, redirectUri, asked) {
      const found = readCode(code);
      if (found.usedBy) refuseUsed(found);
      found.usedBy = newToken();
      if (redirectUri !== undefined && redirectUri !== found.redirectUri) throw new InvalidGrantError("The redirect address is another one");
      checkResource(asked);
      return issue(found.usedBy);
    },

    async exchangeRefreshToken(_client, token, _scopes, asked) {
      checkResource(asked);
      const found = data.refresh[hash(token)];
      if (!found || found.ends <= clock()) throw new InvalidGrantError("Sign in again");
      if (found.used && clock() - found.used > REPEAT_TIME) {
        endFamily(found.family);
        throw new InvalidGrantError("This refresh token was used before");
      }
      found.used ??= clock();
      return issue(found.family);
    },

    async verifyAccessToken(token) {
      const found = data.access[hash(token)];
      if (!found || found.ends <= clock()) throw new InvalidTokenError("Sign in again");
      return { token, clientId: client.id, scopes: [], expiresAt: Math.ceil(found.ends / 1000), resource: new URL(resource) };
    },
  };

  /** The button on the approval page. */
  async function approve(req, res) {
    if (req.headers.origin !== new URL(resource).origin || !(await isMe(req))) return say(res, 403, "Not allowed", "This has to come from my own approval page.");
    const id = req.body?.request;
    const found = typeof id === "string" ? waiting.get(id) : undefined;
    waiting.delete(id);
    if (!found || found.ends <= clock()) return say(res, 400, "Too late", "Go back to Claude and connect again.");
    const code = newToken();
    codes.set(hash(code), { codeChallenge: found.codeChallenge, redirectUri: found.redirectUri, ends: clock() + CODE_TIME });
    const back = new URL(found.redirectUri);
    back.searchParams.set("code", code);
    if (found.state) back.searchParams.set("state", found.state);
    res.set(HEADERS).redirect(303, back.href);
  }

  return { provider, approve };
}
