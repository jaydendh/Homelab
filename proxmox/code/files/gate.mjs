// The gate: a small web server on 127.0.0.1 that lets the agents use two things without holding their keys.
//   - the local model, through Open WebUI (needs an API key)
//   - the agent office (needs a token)
// It runs as its own user `gate`. The agents run as `coder`, who can reach this port but cannot read
// the key files in /etc/code-gate. Node.js standard library only, no packages.
//
// The rules, so that it stays small enough to read in one go:
//   - Only the routes in ROUTES exist. A path must match exactly: no query, no "..", no "//", no
//     absolute URL. Everything else is a 404.
//   - Nothing from the client is passed on except a few harmless headers. Its Authorization and cookies
//     are dropped. The upstream's answer is cut down to a few headers too. Redirects are refused.
//   - The keys are read from files at every request, so a new key needs no restart.
//   - Nothing secret is logged or answered. The log has the method, the route name and the status.
// More routes (for example GitHub) go into ROUTES, upstreamsFrom (where it goes), MISSING (what is said when its
// key is not there) and the tests. If it is a mode the two existing ones do not cover, handle() needs a new branch.
// The firewall only has to change if the gate must reach something other than TCP 80, 443 and 8080.
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { pathToFileURL } from "node:url";
import { pipeline, Transform } from "node:stream";

const MIB = 1024 * 1024;

// Where each route goes. The addresses can be changed with the environment, for the tests.
const upstreamsFrom = (env) => ({
  ai: upstreamUrl(env.GATE_AI_URL || "https://ai.lab.crimsonbadger.org"),
  office: upstreamUrl(env.GATE_OFFICE_URL || "https://office.lab.crimsonbadger.org"),
});
// An address must be http or https. (The error has a code only: the address itself is never printed.)
function upstreamUrl(text) {
  const url = new URL(text);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw Object.assign(new Error("bad upstream"), { code: "ERR_BAD_UPSTREAM" });
  return url;
}

// mode "stream": the body goes through as it comes, both ways (a model answers token by token).
// mode "json": the body is read whole (small), changed, and sent on with a short time limit.
const ROUTES = [
  { id: "ollama-chat", method: "POST", path: "/ollama/v1/chat/completions", upstream: "ai", to: "/ollama/v1/chat/completions", secret: "openwebui-key", mode: "stream", maxBody: 64 * MIB },
  { id: "ollama-models", method: "GET", path: "/ollama/v1/models", upstream: "ai", to: "/ollama/v1/models", secret: "openwebui-key", mode: "stream", maxBody: 0 },
  // The office only ever hears from the machine "code", whatever the client says.
  { id: "office-events", method: "POST", path: "/office/api/events", upstream: "office", to: "/api/events", secret: "office-token", mode: "json", maxBody: 32 * 1024, limitMs: 2000, force: { machine: "code" } },
  { id: "office-team", method: "PUT", path: "/office/api/team", upstream: "office", to: "/api/team", secret: "office-token", mode: "json", maxBody: 32 * 1024, limitMs: 2000, force: { machine: "code" } },
];
const BY_PATH = new Map(ROUTES.map((r) => [r.method + " " + r.path, r]));

const MISSING = {
  "openwebui-key": "The gate has no Open WebUI key yet. The owner can add it with: setup.sh set-ai-key",
  "office-token": "The gate has no office token yet. The owner can add it with: setup.sh set-office-token",
};
const FROM_CLIENT = ["content-type", "accept", "content-length"]; // the only client headers that go on
const FROM_UPSTREAM = ["content-type", "cache-control", "content-length"]; // the only upstream headers that come back
const ERROR_BODY_MAX = 8 * 1024; // an error answer is read whole, so that it can be checked for secrets

/** A key from its file, read now. null when it is missing, empty or not a plain one-line value. */
async function readSecret(dir, name) {
  try {
    const value = (await fs.readFile(`${dir}/${name}`, "utf8")).trim();
    return value && value.length <= 512 && /^[\x21-\x7e]+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** Stops a stream that gets bigger than max. */
class Limit extends Transform {
  constructor(max) { super(); this.max = max; this.seen = 0; }
  _transform(chunk, _enc, done) {
    this.seen += chunk.length;
    done(this.seen > this.max ? Object.assign(new Error("too big"), { code: "TOO_BIG" }) : null, chunk);
  }
}

export function startGate(options = {}) {
  const env = options.env ?? process.env;
  const cfg = {
    host: options.host ?? env.GATE_HOST ?? "127.0.0.1",
    port: Number(options.port ?? env.GATE_PORT ?? 7070),
    secrets: options.secrets ?? env.GATE_SECRETS_DIR ?? "/etc/code-gate",
    // A model may think for minutes without sending a byte, so the limit is long. There is no total limit.
    idleMs: Number(options.idleMs ?? env.GATE_IDLE_MS ?? 15 * 60_000),
    maxActive: Number(options.maxActive ?? env.GATE_MAX_ACTIVE ?? 32),
    upstreams: options.upstreams ?? upstreamsFrom(env),
    log: options.log ?? ((line) => console.log(line)),
  };
  const agents = { "http:": new http.Agent({ keepAlive: false }), "https:": new https.Agent({ keepAlive: false }) };
  let active = 0;

  async function handle(req, res) {
    const route = BY_PATH.get(req.method + " " + req.url);
    let answered = false, logged = false;
    const status = (code) => { logged = true; cfg.log(`${req.method} ${route ? route.id : "-"} ${code}`); };
    // The client may hang up at any moment, also while the gate waits for a file or an upstream
    const gone = () => !req.socket || req.socket.destroyed || res.destroyed;
    // The gate's own answers (errors). They close the connection, so an unread body does no harm.
    const fail = (code, message) => {
      if (answered || res.headersSent || gone()) return;
      answered = true;
      const text = JSON.stringify({ error: message });
      res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store", connection: "close" });
      res.end(text);
      status(code);
    };
    if (!route) return fail(404, "Not found");
    if (active >= cfg.maxActive) return fail(503, "The gate is busy. Try again in a moment.");

    // Counted from here, and uncounted when the connection of this request closes. This is set up before the
    // first await, so a client that hangs up while the gate waits can not leave the count too high.
    active++;
    let ureq = null;
    const timers = [];
    res.on("close", () => {
      active--;
      timers.forEach(clearTimeout);
      if (!res.writableFinished) ureq?.destroy();
      if (!res.writableFinished && !logged) status("aborted");
    });

    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > route.maxBody && route.maxBody > 0) return fail(413, "The request is too big");
    const secret = await readSecret(cfg.secrets, route.secret);
    if (gone()) return; // the client left while the key was being read
    if (!secret) return fail(503, MISSING[route.secret]);

    const up = cfg.upstreams[route.upstream];
    const lib = up.protocol === "https:" ? https : http;
    // A client that goes quiet for the idle limit is dropped (it also covers a model that never answers)
    // (the listener that destroys the socket is added once per connection, below, so a long-lived connection does not collect one per request)
    req.socket.setTimeout(cfg.idleMs);

    const headers = {};
    for (const name of FROM_CLIENT) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    headers.authorization = `Bearer ${secret}`;
    headers["accept-encoding"] = "identity";
    headers["user-agent"] = "code-gate";

    // What comes back from the upstream
    const onResponse = (ures) => {
      if (gone()) { ures.destroy(); return; }
      const code = ures.statusCode;
      if (code >= 300 && code < 400) { ures.destroy(); return fail(502, "The server answered with a redirect, which the gate does not follow"); }
      if (code >= 400 || route.mode === "json") {
        // Read whole (and cut short), and the keys are taken out in case the upstream repeats one
        const parts = [];
        let size = 0;
        ures.on("data", (c) => { if (size < ERROR_BODY_MAX) { parts.push(c); size += c.length; } });
        ures.on("end", () => {
          if (answered || gone()) return;
          answered = true;
          const clean = Buffer.from(Buffer.concat(parts).subarray(0, ERROR_BODY_MAX).toString("utf8").split(secret).join("[hidden]"));
          const out = { "content-length": clean.length };
          for (const name of FROM_UPSTREAM) if (name !== "content-length" && ures.headers[name]) out[name] = ures.headers[name];
          res.writeHead(code, out);
          res.end(clean);
          status(code);
        });
        ures.on("error", () => fail(502, "The connection to the server broke"));
        return;
      }
      answered = true;
      const out = {};
      for (const name of FROM_UPSTREAM) if (ures.headers[name] !== undefined) out[name] = ures.headers[name];
      res.writeHead(code, out);
      // pipeline: if either side breaks, the other is closed too, so nothing is left half open
      pipeline(ures, res, () => {});
      res.on("close", () => { if (res.writableFinished) status(code); });
    };
    const open = (extra) => {
      ureq = lib.request({
        protocol: up.protocol, hostname: up.hostname, port: up.port || undefined, method: route.method, path: route.to,
        headers: { ...headers, ...extra }, agent: agents[up.protocol],
      }, onResponse);
      ureq.setTimeout(cfg.idleMs, () => ureq.destroy(new Error("idle")));
      ureq.on("error", () => (res.headersSent ? res.destroy() : fail(502, "The server could not be reached")));
      return ureq;
    };

    if (route.mode === "stream") {
      if (route.method === "GET") {
        delete headers["content-type"]; delete headers["content-length"];
        req.resume(); // a GET has no body that matters
        open({}).end();
        return;
      }
      const limit = new Limit(route.maxBody);
      limit.on("error", () => { ureq?.destroy(); fail(413, "The request is too big"); });
      req.pipe(limit).pipe(open({}));
      return;
    }

    // mode "json": a small body, read whole, changed, and sent with a short time limit
    timers.push(setTimeout(() => { ureq?.destroy(); fail(504, "The office did not answer in time"); }, route.limitMs));
    // Read with events, not "for await": leaving that loop early would destroy the connection before the answer
    const parts = [];
    const whole = await new Promise((done) => {
      if (gone()) return done(false); // already gone: no event would ever come
      let size = 0, tooBig = false;
      req.on("data", (chunk) => {
        if (tooBig) return;
        size += chunk.length;
        if (size <= route.maxBody) { parts.push(chunk); return; }
        tooBig = true;
        parts.length = 0;
        fail(413, "The request is too big");
        res.once("finish", () => req.destroy()); // stop the upload once the answer is out
      });
      req.on("end", () => done(true));
      req.on("error", () => done(false));
      req.on("close", () => done(false));
    });
    if (!whole || answered || gone()) return; // the client left, or the time ran out, or it was too big
    let body;
    try {
      body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
    } catch {
      return fail(400, "The body must be a JSON object");
    }
    Object.assign(body, route.force);
    const text = Buffer.from(JSON.stringify(body));
    delete headers["content-length"];
    headers["content-type"] = "application/json";
    open({ "content-length": text.length }).end(text);
  }

  const server = http.createServer((req, res) => {
    // An error on a request or an answer (a reset, a broken pipe) must never be an uncaught error
    req.on("error", () => {});
    res.on("error", () => {});
    handle(req, res).catch(() => { // nothing may take the gate down, and nothing of the error is shown
      try {
        if (!res.headersSent && !res.destroyed) { res.writeHead(500, { "content-type": "application/json", connection: "close" }); res.end('{"error":"The gate failed"}'); }
        else res.destroy();
      } catch { /* the connection is gone */ }
    });
  });
  server.on("connection", (socket) => socket.on("timeout", () => socket.destroy()));
  server.requestTimeout = 0; // no total time limit: a long answer is fine (idle limits are set per request)
  server.headersTimeout = 30_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, cfg.host, () => {
      resolve({
        server, port: server.address().port, active: () => active,
        close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
      });
    });
  });
}

// Started by systemd (or by hand): listen, and stop cleanly on SIGTERM. Not when a test imports this file.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let gate;
  try {
    gate = await startGate();
  } catch (error) {
    // A fixed message and the error code, nothing else (an address or a path could be in the text of the error)
    console.log(`The gate could not start (${String(error?.code ?? "unknown").replace(/[^A-Z0-9_]/g, "").slice(0, 40) || "unknown"}).`);
    process.exit(1);
  }
  // Last safety net, only once the gate is running: one broken request must not take it down.
  // Nothing of the error is logged (it could hold a key).
  process.on("uncaughtException", () => console.log("internal error in one request"));
  console.log(`listening on ${gate.server.address().address}:${gate.port}`);
  const stop = () => gate.close().then(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
