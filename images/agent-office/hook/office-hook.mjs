// Agent office hook: picks a few safe fields from a Claude Code hook event and
// sends them to the agent office. No packages. It never prints anything and
// always ends with exit code 0, within 2 seconds.
//
// Privacy: this file READS only the fields named below. A prompt, file content,
// a command's output or an agent's instructions is never copied into what is sent.
//
// The office itself gets no commands. Only with --screen-url, the homepage gets
// one line for each tool an agent uses (the command, the file, the search), so
// that its laptop in the homepage's office can show it. Passwords and keys in
// that line are hidden first (see `mask`).

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EVENTS = new Set([
  "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure",
  "PermissionRequest", "Notification", "Stop", "StopFailure", "Interrupt",
  "SubagentStart", "SubagentStop", "SessionEnd",
]);
const COLORS = new Set(["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"]);
const HATS = new Set(["none", "cap", "helmet", "glasses", "graduation", "beanie", "headphones", "crown", "chef", "bow"]);
const TEXT_LIMIT = 120;
const RAW_LIMIT = 2000; // longer texts are cut before cleaning, so no pattern can run for long
const BREAK = "\u0001"; // marks a line or sentence break inside a parsed value

// ---------- cleaning ----------

const HEX = "[0-9a-f]{1,4}";
const RE_URL = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|(?<![a-z0-9@.\/\\-])(?:[a-z0-9-]+\.)+(?!(?:js|jsx|ts|tsx|mjs|json|md|py|ya?ml|html|css|txt)\/)[a-z]{2,}(?::\d+)?\/\S*|(?<![\w.-])(?:[a-z][\w.-]*|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]):\d{2,5}\/\S*|(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}\/(?!\d{1,2}\b)\S*|[\w.+-]+@[\w.-]+:(?![\/\d\s])\S+/gi;
const RE_EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const RE_IPV4 = /(?<!\d)\d{1,3}(?:\.\d{1,3}){3}(?!\d)/g;
const RE_IPV6 = new RegExp(
  `(?<![\\w:])(?:(?:${HEX}:){7}${HEX}|(?:${HEX}(?::${HEX}){0,6})?::(?:${HEX}(?::${HEX}){0,6})?)(?![\\w:])`,
  "gi",
);
// Folders may contain spaces (they end at a slash); the last part may not.
const RE_WIN_PATH = /\b[A-Za-z]:([\\/])(?:[^\s\\/:*?"<>|]+[\\/]|[^\\/:*?"<>|\r\n]+\1)*[^\s\\/:*?"'<>|]*/g;
const RE_UNC_PATH = /(?<![\\\w])\\\\(?:[^\s\\/:*?"<>|]+[\\/]|[^\\/:*?"<>|\r\n]+\\)+[^\s\\/:*?"'<>|]*/g;
// A quoted path may contain spaces: the whole quoted text is the path.
const RE_QUOTED_PATH = /(["'`\u201c\u2018])(?:[A-Za-z]:|~)?[\\/][^"'`\u201c\u201d\u2018\u2019\r\n]*[\\/][^"'`\u201c\u201d\u2018\u2019\r\n]*["'`\u201d\u2019]/g;
const RE_UNIX_PATH = /(?<![\w.~\/\\])(?:~(?:[\\/][^\s\\/"'<>|]+)+|\/?(?:\/[^\s\/"'<>|]+){2,})\/?/g;
const RE_KEY_PREFIX = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,})/g;
const RE_KEY_LIKE = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/g;

function lastPart(match) {
  const m = /^(.*?)([.,;:!?)\]}'"]*)$/s.exec(match);
  const body = m[1];
  const tail = m[2];
  const parts = body.split(/[\\/]/).filter(Boolean);
  return (parts.length ? parts[parts.length - 1] : "") + tail;
}

// Clean a free text: one line, no web address, IP address, email address,
// full path or key-like string. `file: true` is for a file's name, which keeps
// long names with a date.
//
// Limits: an unquoted Unix path with a space in a folder name can keep the part
// after the space, and a host name without a path is sent as it is.
export function clean(text, { file = false } = {}) {
  if (typeof text !== "string") return "";
  let t = cut(text, RAW_LIMIT);
  t = t.replace(RE_URL, "[link]");
  t = t.replace(RE_EMAIL, "[email]");
  t = t.replace(RE_IPV4, "[address]");
  t = t.replace(RE_IPV6, (m) => (/[0-9a-f]/i.test(m) ? "[address]" : m));
  t = t.replace(RE_WIN_PATH, lastPart);
  t = t.replace(RE_UNC_PATH, lastPart);
  t = t.replace(RE_QUOTED_PATH, (m) => lastPart(m.slice(1, -1)));
  t = t.replace(RE_UNIX_PATH, lastPart);
  t = t.replace(RE_KEY_PREFIX, "[hidden]");
  if (!file) {
    t = t.replace(RE_KEY_LIKE, (m) => (/[A-Za-z]/.test(m) && /\d/.test(m) ? "[hidden]" : m));
  }
  return t.replace(/[\u0000-\u001f\u007f\u2028\u2029\s]+/g, " ").trim().toWellFormed();
}

function cut(text, limit) {
  if (text.length <= limit) return text;
  let s = text.slice(0, limit);
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1); // do not split a surrogate pair
  return s.trimEnd();
}

const text = (v, limit, opts) => cut(clean(v, opts), limit);

// A name (tool, helper, role, project, an agent's name) is not a free text:
// one line and a length limit, nothing else, so that names keep their shape
// and still match each other.
function name(v, limit) {
  if (typeof v !== "string") return "";
  const one = cut(v, RAW_LIMIT).replace(/[\u0000-\u001f\u007f\u2028\u2029\s]+/g, " ").trim().toWellFormed();
  return cut(one, limit);
}

// ---------- event ----------

const sha16 = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 16);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");

function normalizeDir(p) {
  let d = str(p).replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[a-z]:/i.test(d)) d = d.toLowerCase();
  return d;
}
function baseName(p) {
  const parts = str(p).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function projectName(input, projectDir, home) {
  let dir = str(projectDir);
  if (!dir || baseName(dir).startsWith("scratch-")) dir = str(input.cwd);
  if (!dir) return "";
  if (home && normalizeDir(dir) === normalizeDir(home)) return "home";
  return baseName(dir);
}

function detailOf(tool, ti) {
  if (!isObject(ti)) return "";
  switch (tool) {
    case "Bash":
    case "PowerShell":
    case "Agent":
      return text(ti.description, TEXT_LIMIT);
    case "Read":
    case "Edit":
    case "Write":
      return text(baseName(ti.file_path), TEXT_LIMIT, { file: true });
    case "NotebookEdit":
      return text(baseName(ti.notebook_path), TEXT_LIMIT, { file: true });
    case "Skill":
      return text(ti.skill, TEXT_LIMIT);
    default:
      return "";
  }
}

function taskOf(input, tool, ti) {
  if (isObject(ti)) {
    if (tool === "mcp__ccd_turn__update_plan") {
      const t = text(ti.intro, TEXT_LIMIT);
      if (t) return t;
    } else if (tool === "TaskCreate") {
      const t = text(ti.subject, TEXT_LIMIT);
      if (t) return t;
    } else if (tool === "TodoWrite" && Array.isArray(ti.todos)) {
      const entry = ti.todos.find((x) => isObject(x) && x.status === "in_progress");
      if (entry) {
        const t = text(entry.content, TEXT_LIMIT);
        if (t) return t;
      }
    }
  }
  return text(input.session_title, TEXT_LIMIT);
}

export function toEvent(input, { machine, now, home, projectDir } = {}) {
  if (!isObject(input)) return null;
  const event = input.hook_event_name;
  if (!EVENTS.has(event)) return null;
  if (event === "Notification" && input.notification_type !== "permission_prompt") return null;
  if (input.agent_type === "web-fetch") return null;
  if (typeof input.session_id !== "string" || !input.session_id) return null;
  const machineName = name(machine, 32);
  if (!machineName) return null;

  const tool = str(input.tool_name);
  const ti = input.tool_input;
  const helper = tool === "Agent"
    ? name((isObject(ti) && ti.subagent_type) || "general-purpose", 40)
    : "";

  return {
    machine: machineName,
    session: sha16(input.session_id),
    agent: typeof input.agent_id === "string" && input.agent_id ? sha16(input.agent_id) : "",
    role: name(input.agent_type, 40) || "claude",
    project: name(projectName(input, projectDir, home), 60),
    event,
    tool: name(tool, 80),
    helper,
    detail: detailOf(tool, ti),
    task: taskOf(input, tool, ti),
    at: Math.trunc(Number(now)),
  };
}

// ---------- the laptop: what exactly an agent runs ----------

const LINE_LIMIT = 1500;
const HIDDEN = "[hidden]";
const SECRET_WORD = "(?:pass(?:word|wd|phrase)?|pwd|secrets?|tokens?|credentials?|api[-_]?keys?|access[-_]?keys?|private[-_]?keys?|auth[-_]?keys?|encryption[-_]?keys?|authorization)";
const VALUE = `(?:"(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s"';|&)]+)`;
const MASKS = [
  // a private key or certificate, also when its end was cut off
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, HIDDEN],
  // user:password@ in an address
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s\/@"']+@/gi, `$1${HIDDEN}@`],
  // Bearer and Basic
  [/\b(bearer|basic)\s+(?!\$)[A-Za-z0-9._~+\/=-]{6,}/gi, `$1 ${HIDDEN}`],
  // header "X-Api-Key: value"
  [new RegExp(`\\b([\\w-]{0,40}${SECRET_WORD}[\\w-]{0,40}["']?\\s*:\\s*)(?!\\s*(?:bearer|basic)\\b)${VALUE}`, "gi"), `$1${HIDDEN}`],
  // PASSWORD=value, --token=value, "secret" = "value"
  [new RegExp(`([\\w-]{0,40}${SECRET_WORD}[\\w-]{0,40}["']?\\s?=\\s?)${VALUE}`, "gi"), `$1${HIDDEN}`],
  // --password value
  [new RegExp(`(--?[\\w-]{0,40}${SECRET_WORD}[\\w-]{0,40}\\s+)(?!-)${VALUE}`, "gi"), `$1${HIDDEN}`],
  // the values of a Secret made by hand
  [new RegExp(`(--from-literal[= ][\\w.-]+=)${VALUE}`, "gi"), `$1${HIDDEN}`],
  // curl -u name:password, sshpass -p, mysql -pword
  [new RegExp(`(\\bcurl\\b[^\\n|;]*?\\s(?:-u|--user)[= ]?)${VALUE}`, "gi"), `$1${HIDDEN}`],
  [new RegExp(`(\\bsshpass\\s+-p\\s*)${VALUE}`, "gi"), `$1${HIDDEN}`],
  [new RegExp(`(\\b(?:mysql|mysqldump|mariadb)\\b[^\\n|;]*?\\s-p)(?=\\S)${VALUE}`, "gi"), `$1${HIDDEN}`],
  // well-known keys, and long runs of letters and digits that look like one
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|eyJ[\w-]{10,}(?:\.[\w-]+)*|tskey-[\w-]+|glpat-[\w-]{16,})/g, HIDDEN],
  [/(?<![A-Za-z0-9_])(?=[A-Za-z0-9_+=]*\d)(?=[A-Za-z0-9_+=]*[A-Za-z])[A-Za-z0-9_+]{28,}={0,2}(?![A-Za-z0-9_])/g, HIDDEN],
];

// Hides what looks like a password or a key, and keeps the rest as it is, with its line breaks.
export function mask(value) {
  if (typeof value !== "string") return "";
  // Longer than what is sent, so that a secret cut in two at the limit is still seen whole.
  let t = value.slice(0, LINE_LIMIT * 4).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[\u2028\u2029]/g, "\n");
  for (const [pattern, to] of MASKS) t = t.replace(pattern, to);
  t = t.trim().toWellFormed();
  return t.length > LINE_LIMIT ? cut(t, LINE_LIMIT - 1) + "…" : t;
}

function lineOf(tool, ti) {
  if (!isObject(ti)) return "";
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return mask(ti.command);
    case "Read":
    case "Edit":
    case "Write":
      return mask(ti.file_path);
    case "NotebookEdit":
      return mask(ti.notebook_path);
    case "Grep":
    case "Glob":
      return mask(str(ti.pattern) + (str(ti.path) ? `  in ${ti.path}` : ""));
    case "WebFetch":
      return mask(str(ti.url).replace(/[?#].*$/s, "")); // what comes after ? may hold a key
    case "WebSearch":
      return mask(ti.query);
    case "Agent":
      return mask(`${str(ti.subagent_type) || "general-purpose"}: ${str(ti.description)}`);
    case "Skill":
      return mask(ti.skill);
    default:
      return "";
  }
}

const PHASES = { PreToolUse: "start", PostToolUse: "done", PostToolUseFailure: "failed" };

// One line for the laptop, or null. `event` is what toEvent made of the same input.
export function toLine(input, event) {
  if (!event || !(event.event in PHASES) || !event.tool) return null;
  const line = lineOf(event.tool, input.tool_input);
  return {
    machine: event.machine,
    role: event.role,
    chat: event.agent || event.session,
    id: sha16(str(input.tool_use_id) || `${event.session} ${event.tool} ${line}`),
    phase: PHASES[event.event],
    tool: event.tool,
    note: event.tool === "Bash" || event.tool === "PowerShell" ? event.detail : "",
    line,
    at: event.at,
  };
}

// ---------- the team ----------

// Reads the lines of the top part (between the first two --- lines).
function topPart(source) {
  if (typeof source !== "string") return null;
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0].trimEnd() !== "---") return null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trimEnd() === "---") return lines.slice(1, i);
  }
  return null;
}

// Reads a quoted value that may run over several lines. Returns [value, nextLine].
function quoted(lines, i, first, q) {
  let out = "";
  let line = first;
  for (;;) {
    for (let k = 0; k < line.length; k++) {
      const c = line[k];
      if (q === '"' && c === "\\") {
        const n = line[++k];
        if (n === "n") out += BREAK;
        else if (n === "t") out += " ";
        else if (n !== undefined) out += n;
      } else if (c === q) {
        if (q === "'" && line[k + 1] === "'") { out += "'"; k++; } else return [out, i + 1];
      } else out += c;
    }
    if (++i >= lines.length) return [out, i];
    out += " ";
    line = lines[i].trim();
  }
}

function parseTop(lines) {
  const out = {};
  let i = 0;
  while (i < lines.length) {
    const m = /^([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/.exec(lines[i]);
    if (!m) { i++; continue; }
    const key = m[1];
    const v = (m[2] ?? "").trim();
    let value;
    if (v[0] === '"' || v[0] === "'") {
      [value, i] = quoted(lines, i, v.slice(1), v[0]);
    } else if (v[0] === ">" || v[0] === "|") {
      const parts = [];
      i++;
      while (i < lines.length && (lines[i].trim() === "" || /^\s/.test(lines[i]))) {
        parts.push(lines[i].trim() === "" ? BREAK : lines[i].trim());
        i++;
      }
      value = parts.join(" ");
    } else {
      value = v.replace(/\s+#.*$/, "");
      i++;
      while (i < lines.length && /^\s+\S/.test(lines[i])) { value += " " + lines[i].trim(); i++; }
    }
    if (!(key in out)) out[key] = value;
  }
  return out;
}

const SENTENCE_END = /(?<!\be\.g|\bi\.e|\betc|\bvs)[.!?](?=\s|$)|\u0001/;

function aboutOf(description) {
  let d = cut(description, RAW_LIMIT).replace(/\\n/g, BREAK).replace(/^[\s\u0001]+/, "");
  const m = SENTENCE_END.exec(d);
  if (m) d = d.slice(0, m[0] === BREAK || m[0] === "." ? m.index : m.index + 1);
  d = d.replace(/^use this agent when the user\s*/i, "");
  d = clean(d.replace(/\u0001/g, " "));
  if (d) d = d[0].toUpperCase() + d.slice(1);
  if (d.length > TEXT_LIMIT) d = cut(d, TEXT_LIMIT - 1) + "…";
  return d;
}

export function readAgent(source) {
  const lines = topPart(source);
  if (!lines) return null;
  const f = parseTop(lines);
  const agentName = name((f.name ?? "").replace(/\u0001/g, " "), 40);
  const about = aboutOf(f.description ?? "");
  if (!agentName || !about) return null;
  const color = (f.color ?? "").trim().toLowerCase();
  const hat = (f.hat ?? "").trim().toLowerCase();
  return {
    name: agentName,
    about,
    color: COLORS.has(color) ? color : "",
    hat: HATS.has(hat) ? hat : "",
  };
}

const FILE_HEAD_BYTES = 16 * 1024;
const MAX_AGENTS = 40;
const MAX_FILES = 1000;

export function orderTeamFiles(items) {
  return [...items].sort((a, b) => {
    if (a.time !== b.time) return a.time - b.time;
    return a.agent.name < b.agent.name ? -1 : a.agent.name > b.agent.name ? 1 : 0;
  });
}

function listMarkdown(dir, found = [], depth = 0) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    if (found.length >= MAX_FILES) break;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 8) listMarkdown(p, found, depth + 1);
    } else if (e.isFile() && /\.md$/i.test(e.name)) {
      found.push(p);
    }
  }
  return found;
}

function readHead(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(FILE_HEAD_BYTES);
    const n = readSync(fd, buf, 0, FILE_HEAD_BYTES, 0);
    return buf.toString("utf8", 0, n);
  } finally {
    closeSync(fd);
  }
}

export function readTeam(directory) {
  const items = [];
  for (const path of listMarkdown(directory)) {
    try {
      const st = statSync(path);
      const agent = readAgent(readHead(path));
      if (agent) items.push({ time: st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs, agent });
    } catch {
      // unreadable file: skipped
    }
  }
  return orderTeamFiles(items).slice(0, MAX_AGENTS).map((x) => x.agent);
}

// ---------- the program ----------

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length - 1; i += 2) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

function send(base, method, path, token, body, ms) {
  return fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(Math.max(50, ms)),
    redirect: "error", // an answer must not send the event on to another address
  }).then((r) => r.arrayBuffer()).catch(() => {});
}

async function main() {
  const at = Date.now(); // first action
  // Short name-lookup limits (Linux). On Windows a lookup that hangs can keep
  // the process up to the system's own limit, even after process.exit: a known
  // limit that we accept.
  process.env.RES_OPTIONS = "timeout:1 attempts:1 ndots:1";
  let limit = 2000;
  let timer = setTimeout(() => process.exit(0), limit);
  try {
    const args = parseArgs(process.argv.slice(2));
    let input;
    try {
      input = JSON.parse(await readStdin());
    } catch {
      return;
    }
    const event = toEvent(input, {
      machine: args.machine,
      now: at,
      home: homedir(),
      projectDir: process.env.CLAUDE_PROJECT_DIR,
    });
    if (!event || !args.url || !args["token-file"]) return;
    if (event.event === "SessionEnd") {
      limit = 900; // the goodbye may take one second at most
      clearTimeout(timer);
      timer = setTimeout(() => process.exit(0), Math.max(0, limit - (Date.now() - at)));
    }
    const token = readFileSync(args["token-file"], "utf8").trim();
    if (!token) return;
    const base = args.url.replace(/\/+$/, "");
    const left = () => limit - (Date.now() - at) - 100;

    const jobs = [send(base, "POST", "/api/events", token, JSON.stringify(event), left())];
    const line = args["screen-url"] ? toLine(input, event) : null;
    if (line) jobs.push(send(args["screen-url"].replace(/\/+$/, ""), "POST", "/api/screen", token, JSON.stringify(line), left()));
    if (event.event === "SessionStart" || event.event === "UserPromptSubmit") {
      const agents = readTeam(args["agents-dir"] || join(homedir(), ".claude", "agents"));
      let body = JSON.stringify({ machine: event.machine, agents });
      while (agents.length && Buffer.byteLength(body) > 16000) {
        agents.pop();
        body = JSON.stringify({ machine: event.machine, agents });
      }
      jobs.push(send(base, "PUT", "/api/team", token, body, left()));
    }
    await Promise.allSettled(jobs);
  } catch {
    // never fail, never print
  } finally {
    clearTimeout(timer);
    process.exit(0);
  }
}

// Run as a program? A file from a ConfigMap folder is a link, so compare real paths.
function runAsProgram() {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (runAsProgram()) {
  process.on("uncaughtException", () => process.exit(0));
  process.on("unhandledRejection", () => process.exit(0));
  main();
}
