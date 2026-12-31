// A fake agent office for the tests. It checks every body as strictly as the agent office (images/agent-office/app/office.py)
// does (extra fields forbidden, the same limits and lists) and keeps what it got. It is not deployed.
import http from "node:http";

const EVENTS = new Set(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
  "PermissionRequest", "Notification", "Stop", "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd"]);
const COLORS = new Set(["", "red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"]);
const HATS = new Set(["", "none", "cap", "helmet", "glasses", "graduation", "beanie", "headphones", "crown", "chef", "bow"]);

const text = (v, min, max) => typeof v === "string" && [...v].length >= min && [...v].length <= max;
function only(body, fields) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return "not an object";
  for (const k of Object.keys(body)) if (!fields.includes(k)) return `extra field ${k}`;
  return null;
}

export function checkEvent(b) {
  const bad = only(b, ["machine", "session", "agent", "role", "project", "event", "tool", "helper", "detail", "task", "at"]);
  if (bad) return bad;
  if (!text(b.machine, 1, 32)) return "machine";
  if (!/^[0-9a-f]{16}$/.test(b.session ?? "")) return "session";
  if (!/^([0-9a-f]{16})?$/.test(b.agent ?? "")) return "agent";
  if (!text(b.role, 1, 40)) return "role";
  for (const [k, max] of [["project", 60], ["tool", 80], ["helper", 40], ["detail", 120], ["task", 120]]) {
    if (b[k] !== undefined && !text(b[k], 0, max)) return k;
  }
  if (!EVENTS.has(b.event)) return "event";
  if (!Number.isInteger(b.at)) return "at";
  return null;
}

export function checkTeam(b) {
  const bad = only(b, ["machine", "agents"]);
  if (bad) return bad;
  if (!text(b.machine, 1, 32)) return "machine";
  if (!Array.isArray(b.agents) || b.agents.length > 40) return "agents";
  for (const a of b.agents) {
    const e = only(a, ["name", "about", "color", "hat"]);
    if (e) return e;
    if (!text(a.name, 1, 40)) return "name";
    if (a.about !== undefined && !text(a.about, 0, 120)) return "about";
    if (a.color !== undefined && !COLORS.has(a.color)) return "color";
    if (a.hat !== undefined && !HATS.has(a.hat)) return "hat";
  }
  return null;
}

/** token: null means that no Authorization header is allowed
 *  mode: "ok", "down" (closes the connection), "hang" (never answers) or "error" (answers 500) */
export async function startOffice({ token = "secret-token", mode = "ok", port = 0 } = {}) {
  const got = { events: [], teams: [], bad: [], raw: [], requests: 0 };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    got.requests++;
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      got.raw.push(body);
      if (state.mode === "hang") return;
      if (state.mode === "down") return req.socket.destroy();
      // token null: the gate adds the token, so the plugin itself must send none
      const wanted = token === null ? undefined : `Bearer ${token}`;
      if (req.headers.authorization !== wanted) { res.writeHead(401).end(); return; }
      let json, problem = null;
      try { json = JSON.parse(body); } catch { problem = "not json"; }
      if (!problem && req.method === "POST" && req.url === "/api/events") problem = checkEvent(json);
      else if (!problem && req.method === "PUT" && req.url === "/api/team") problem = checkTeam(json);
      else if (!problem) problem = `no such route ${req.method} ${req.url}`;
      if (problem) { got.bad.push({ problem, body }); res.writeHead(422).end(); return; }
      (req.url === "/api/team" ? got.teams : got.events).push(json);
      res.writeHead(state.mode === "error" ? 500 : 200, { "content-type": "application/json" }).end("{}");
    });
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  server.unref();
  const state = {
    mode, got,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((done) => server.close(done)); },
  };
  return state;
}
