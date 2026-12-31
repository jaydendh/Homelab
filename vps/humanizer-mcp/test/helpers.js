import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, createLocalJWKSet, SignJWT } from "jose";
import { createApp } from "../src/app.js";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256" }] });
const stranger = (await generateKeyPair("RS256")).privateKey;

export const ACCESS = { team: "example", aud: "test-aud", email: "me@example.com" };
export const CLIENT = { id: "claude", secret: "client-secret-for-tests" };
export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

export function accessHeader({ email = "Me@Example.com", aud = ACCESS.aud, issuer = "https://example.cloudflareaccess.com", forged = false, expires = "5m" } = {}) {
  return new SignJWT({ email }).setProtectedHeader({ alg: "RS256" }).setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime(expires).sign(forged ? stranger : privateKey);
}

export async function start(options = {}) {
  const clock = { now: Date.now() };
  const storePath = options.storePath ?? join(mkdtempSync(join(tmpdir(), "humanizer-")), "tokens.json");
  const logs = [];
  let app;
  const server = createServer((req, res) => app(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://localhost:${server.address().port}`;
  app = createApp({
    publicUrl: url, client: CLIENT, access: ACCESS, accessKeys: keys, storePath, clock: () => clock.now,
    terms: options.terms ?? [], humanize: options.humanize ?? (async (t) => t), log: (line) => logs.push(line),
  });
  return { url, clock, storePath, logs, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
}

export const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

export function authorizeUrl(url, challenge, extra = {}) {
  const q = new URLSearchParams({ response_type: "code", client_id: CLIENT.id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: "S256", state: "s1", resource: `${url}/mcp`, ...extra });
  return `${url}/authorize?${q}`;
}

export async function approve(url, page, headers = {}) {
  const request = (await page.text()).match(/name="request" value="([^"]+)"/)?.[1];
  return fetch(`${url}/authorize/approve`, {
    method: "POST", redirect: "manual",
    headers: { origin: url, "cf-access-jwt-assertion": await accessHeader(), ...headers },
    body: new URLSearchParams({ request }),
  });
}

export const token = (url, fields) =>
  fetch(`${url}/token`, { method: "POST", body: new URLSearchParams({ client_id: CLIENT.id, client_secret: CLIENT.secret, ...fields }) });

export async function getCode(url) {
  const { verifier, challenge } = pkce();
  const page = await fetch(authorizeUrl(url, challenge), { headers: { "cf-access-jwt-assertion": await accessHeader() } });
  const back = new URL((await approve(url, page)).headers.get("location"));
  return { code: back.searchParams.get("code"), state: back.searchParams.get("state"), verifier };
}

export async function signIn(url) {
  const { code, verifier } = await getCode(url);
  const answer = await token(url, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: CALLBACK, resource: `${url}/mcp` });
  if (!answer.ok) throw new Error(`sign-in failed: ${await answer.text()}`);
  return answer.json();
}

export const callMcp = (url, bearer, body = { jsonrpc: "2.0", id: 1, method: "tools/list" }) =>
  fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(bearer && { authorization: `Bearer ${bearer}` }) },
    body: JSON.stringify(body),
  });
