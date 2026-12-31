import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { accessHeader, approve, authorizeUrl, CALLBACK, callMcp, getCode, pkce, signIn, start, token } from "./helpers.js";

const run = (name, fn, options) =>
  test(name, async () => {
    const s = await start(options);
    try { await fn(s); } finally { await s.close(); }
  });
const HOUR = 3_600_000;
const refresh = (url, refresh_token) => token(url, { grant_type: "refresh_token", refresh_token });

run("without a good token there is a 401 that points to the sign-in", async ({ url, clock }) => {
  const { access_token } = await signIn(url);
  assert.equal((await callMcp(url, access_token)).status, 200);
  for (const bearer of [null, "wrong"]) {
    const answer = await callMcp(url, bearer);
    assert.equal(answer.status, 401);
    const address = answer.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
    const about = await (await fetch(address)).json();
    assert.equal(about.resource, `${url}/mcp`);
    const signIn = await (await fetch(`${url}/.well-known/oauth-authorization-server`)).json();
    assert.equal(new URL(about.authorization_servers[0]).origin, url);
    assert.deepEqual(signIn.code_challenge_methods_supported, ["S256"]);
    assert.equal(signIn.registration_endpoint, undefined);
  }
  clock.now += HOUR + 1000;
  assert.equal((await callMcp(url, access_token)).status, 401);
});

run("only I get the approval page", async ({ url }) => {
  const { challenge } = pkce();
  const visit = async (header) => fetch(authorizeUrl(url, challenge), { redirect: "manual", headers: header ? { "cf-access-jwt-assertion": header } : {} });
  assert.equal((await visit(await accessHeader())).status, 200);
  const bad = [
    null, "nonsense", await accessHeader({ forged: true }), await accessHeader({ email: "you@example.com" }),
    await accessHeader({ aud: "other" }), await accessHeader({ issuer: "https://other.cloudflareaccess.com" }), await accessHeader({ expires: "-1m" }),
  ];
  for (const header of bad) {
    const answer = await visit(header);
    assert.equal(answer.status, 403);
    assert.ok(!(await answer.text()).includes('name="request"'));
  }
});

run("approving needs me, this site and a request that is still open", async ({ url, clock }) => {
  const { challenge } = pkce();
  const page = async () => fetch(authorizeUrl(url, challenge), { headers: { "cf-access-jwt-assertion": await accessHeader() } });
  const first = await page();
  assert.match(first.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(first.headers.get("x-frame-options"), "DENY");
  assert.equal((await approve(url, first, { origin: "https://evil.example" })).status, 403);
  assert.equal((await approve(url, await page(), { "cf-access-jwt-assertion": await accessHeader({ forged: true }) })).status, 403);
  const old = await page();
  clock.now += 6 * 60_000;
  assert.equal((await approve(url, old)).status, 400);
});

run("the page shows where the code goes, without running anything from the address", async ({ url }) => {
  const { challenge } = pkce();
  const page = await fetch(authorizeUrl(url, challenge, { state: '"><script>x</script>' }), { headers: { "cf-access-jwt-assertion": await accessHeader() } });
  const html = await page.text();
  assert.match(html, /claude\.ai/);
  assert.ok(!html.includes("<script"));
});

run("another redirect address or client is refused before the page", async ({ url }) => {
  const headers = { "cf-access-jwt-assertion": await accessHeader() };
  const { challenge } = pkce();
  for (const extra of [{ redirect_uri: "https://claude.ai.evil.example/api/mcp/auth_callback" }, { redirect_uri: `${CALLBACK}/x` }, { client_id: "other" }]) {
    assert.equal((await fetch(authorizeUrl(url, challenge, extra), { headers, redirect: "manual" })).status, 400);
  }
});

run("a code works once, with the right verifier, address and secret, for 5 minutes", async ({ url, clock }) => {
  const use = (c, extra = {}) => token(url, { grant_type: "authorization_code", code: c.code, code_verifier: c.verifier, redirect_uri: CALLBACK, ...extra });
  const good = await getCode(url);
  assert.equal(good.state, "s1");
  assert.equal((await use(good)).status, 200);
  assert.equal((await use(good)).status, 400);
  assert.equal((await use(await getCode(url), { code_verifier: pkce().verifier })).status, 400);
  assert.equal((await use(await getCode(url), { redirect_uri: "https://claude.ai/" })).status, 400);
  assert.equal((await use(await getCode(url), { resource: "https://other.example/mcp" })).status, 400);
  assert.ok((await use(await getCode(url), { client_secret: "wrong" })).status >= 400);
  const old = await getCode(url);
  clock.now += 5 * 60_000 + 1000;
  assert.equal((await use(old)).status, 400);
});

run("a refresh replaces both tokens, and a copied old one ends the sign-in", async ({ url, clock }) => {
  const one = await signIn(url);
  const answer = await refresh(url, one.refresh_token);
  const two = await answer.json();
  assert.equal(answer.status, 200);
  assert.equal((await callMcp(url, two.access_token)).status, 200);
  clock.now += 2 * 60_000;
  const again = await refresh(url, one.refresh_token);
  assert.equal(again.status, 400);
  assert.equal((await again.json()).error, "invalid_grant");
  assert.equal((await callMcp(url, two.access_token)).status, 401);
  assert.equal((await refresh(url, two.refresh_token)).status, 400);
});

run("a refresh token ends after 30 days", async ({ url, clock }) => {
  const { refresh_token } = await signIn(url);
  clock.now += 30 * 24 * HOUR + 1000;
  assert.equal((await refresh(url, refresh_token)).status, 400);
});

test("a restart keeps me signed in, and the file holds no token", async () => {
  const first = await start();
  const tokens = await signIn(first.url);
  await first.close();
  const file = readFileSync(first.storePath, "utf8");
  assert.ok(!file.includes(tokens.access_token) && !file.includes(tokens.refresh_token));
  assert.equal(statSync(first.storePath).mode & 0o777, 0o600);
  const second = await start({ storePath: first.storePath });
  try {
    assert.equal((await callMcp(second.url, tokens.access_token)).status, 200);
    assert.equal((await refresh(second.url, tokens.refresh_token)).status, 200);
  } finally {
    await second.close();
  }
});

run("asking twice because an answer got lost doesn't sign me out", async ({ url, clock }) => {
  const one = await signIn(url);
  const answers = await Promise.all([refresh(url, one.refresh_token), refresh(url, one.refresh_token)]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  clock.now += 30_000;
  const late = await refresh(url, one.refresh_token);
  assert.equal(late.status, 200);
  assert.equal((await callMcp(url, (await late.json()).access_token)).status, 200);
});

run("a code used twice ends the first sign-in too", async ({ url }) => {
  const c = await getCode(url);
  const use = () => token(url, { grant_type: "authorization_code", code: c.code, code_verifier: c.verifier, redirect_uri: CALLBACK });
  const { access_token } = await (await use()).json();
  assert.equal((await use()).status, 400);
  assert.equal((await callMcp(url, access_token)).status, 401);
});

run("junk from others doesn't lock me out, and one IPv6 network counts as one", async ({ url }) => {
  const { refresh_token } = await signIn(url);
  const junk = (ip) => fetch(`${url}/token`, { method: "POST", headers: { "cf-connecting-ip": ip }, body: new URLSearchParams({ client_id: "claude", client_secret: "no" }) });
  let last;
  for (let i = 0; i <= 100; i++) last = await junk(`2001:db8::${i.toString(16)}`);
  assert.equal(last.status, 429);
  const mine = await fetch(`${url}/token`, {
    method: "POST", headers: { "cf-connecting-ip": "2001:db8::1" },
    body: new URLSearchParams({ client_id: "claude", client_secret: "client-secret-for-tests", grant_type: "refresh_token", refresh_token }),
  });
  assert.equal(mine.status, 200);
});
