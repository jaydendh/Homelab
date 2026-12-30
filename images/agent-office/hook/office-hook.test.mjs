// Tests for the agent office hook script. Run: node --test 'images/agent-office/hook/*.test.mjs'
// Every input here is made up. Folders are temporary.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clean,
  toEvent,
  toLine,
  mask,
  readAgent,
  readTeam,
  orderTeamFiles,
} from "./office-hook.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "office-hook.mjs");
const MARK = "SECRET-MARKER";
const NOW = 1797724800000;
const OPTS = { machine: "pc", now: NOW, home: "C:\\Users\\me", projectDir: "C:\\Users\\me\\code\\my-app" };

const sha16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const ev = (input, opts = {}) => toEvent(input, { ...OPTS, ...opts });
const pre = (tool_name, tool_input, extra = {}) => ({
  session_id: "sess-1",
  cwd: "C:\\somewhere",
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input,
  ...extra,
});

// ---------- toEvent: fields ----------

test("toEvent: main session fields", () => {
  const e = ev(pre("Bash", { command: "ls", description: "List files" }));
  assert.deepEqual(e, {
    machine: "pc",
    session: sha16("sess-1"),
    agent: "",
    role: "claude",
    project: "my-app",
    event: "PreToolUse",
    tool: "Bash",
    helper: "",
    detail: "List files",
    task: "",
    at: NOW,
  });
});

test("toEvent: helper fields", () => {
  const e = ev(pre("Read", { file_path: "/a/b/c.txt" }, { agent_id: "agent-xyz", agent_type: "builder" }));
  assert.equal(e.agent, sha16("agent-xyz"));
  assert.equal(e.role, "builder");
  assert.equal(e.session, sha16("sess-1"));
  assert.equal(e.detail, "c.txt");
  assert.match(e.session, /^[0-9a-f]{16}$/);
});

test("toEvent: event without tool has empty tool, helper, detail, task", () => {
  const e = ev({ session_id: "s", hook_event_name: "Stop", last_assistant_message: "hi" });
  assert.equal(e.tool, "");
  assert.equal(e.helper, "");
  assert.equal(e.detail, "");
  assert.equal(e.task, "");
});

test("toEvent: null for unknown event, bad input, missing session", () => {
  assert.equal(ev({ session_id: "s", hook_event_name: "PreCompact" }), null);
  assert.equal(ev({ session_id: "s" }), null);
  assert.equal(ev(null), null);
  assert.equal(ev("text"), null);
  assert.equal(ev({ hook_event_name: "Stop" }), null);
});

test("toEvent: notifications other than permission_prompt give null", () => {
  const base = { session_id: "s", hook_event_name: "Notification", message: "x" };
  assert.equal(ev({ ...base, notification_type: "idle_prompt" }), null);
  assert.equal(ev({ ...base }), null);
  assert.equal(ev({ ...base, notification_type: "permission_prompt" }).event, "Notification");
});

test("toEvent: web-fetch helper sends nothing", () => {
  assert.equal(ev(pre("Read", { file_path: "/a/b" }, { agent_id: "a", agent_type: "web-fetch" })), null);
  assert.equal(ev({ session_id: "s", hook_event_name: "SubagentStart", agent_id: "a", agent_type: "web-fetch" }), null);
});

test("toEvent: every known event is accepted", () => {
  for (const name of "SessionStart UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure PermissionRequest Stop StopFailure Interrupt SubagentStart SubagentStop SessionEnd".split(" ")) {
    assert.equal(ev({ session_id: "s", hook_event_name: name }).event, name);
  }
});

// ---------- project ----------

test("project from projectDir (Windows and Unix), also when cwd is elsewhere", () => {
  const i = { session_id: "s", hook_event_name: "Stop", cwd: "C:\\elsewhere\\other" };
  assert.equal(ev(i, { projectDir: "C:\\Users\\me\\code\\my-app" }).project, "my-app");
  assert.equal(ev(i, { projectDir: "/home/node/Homelab" }).project, "Homelab");
  assert.equal(ev(i, { projectDir: "/home/node/Homelab/" }).project, "Homelab");
});

test("project from cwd without projectDir or with a scratch- folder", () => {
  const i = { session_id: "s", hook_event_name: "Stop", cwd: "C:\\work\\real-project" };
  assert.equal(ev(i, { projectDir: undefined }).project, "real-project");
  assert.equal(ev(i, { projectDir: "" }).project, "real-project");
  assert.equal(ev(i, { projectDir: "C:\\Users\\me\\scratch-4711" }).project, "real-project");
  assert.equal(ev({ ...i, cwd: "/srv/x" }, { projectDir: "/tmp/scratch-abc" }).project, "x");
});

test("project is 'home' for the user's own home folder", () => {
  const i = { session_id: "s", hook_event_name: "Stop", cwd: "C:\\Users\\me" };
  assert.equal(ev(i, { projectDir: undefined, home: "C:\\Users\\me" }).project, "home");
  assert.equal(ev(i, { projectDir: undefined, home: "c:/users/me/" }).project, "home");
  assert.equal(ev(i, { projectDir: "/home/node", home: "/home/node" }).project, "home");
  assert.equal(ev({ ...i, cwd: "C:\\Users\\me\\code" }, { projectDir: undefined, home: "C:\\Users\\me" }).project, "code");
});

// ---------- detail ----------

test("detail: description for Bash, PowerShell and Agent", () => {
  assert.equal(ev(pre("Bash", { command: "rm -rf x", description: "Run the tests" })).detail, "Run the tests");
  assert.equal(ev(pre("PowerShell", { command: "gci", description: "List folder" })).detail, "List folder");
  assert.equal(ev(pre("Agent", { prompt: "do", description: "Review task 2", subagent_type: "reviewer" })).detail, "Review task 2");
  assert.equal(ev(pre("Bash", { command: "ls" })).detail, "");
});

test("detail: file name for Read, Edit, Write, NotebookEdit", () => {
  assert.equal(ev(pre("Read", { file_path: "C:\\proj\\src\\main.py" })).detail, "main.py");
  assert.equal(ev(pre("Edit", { file_path: "/proj/src/app.ts", old_string: "a", new_string: "b" })).detail, "app.ts");
  assert.equal(ev(pre("Write", { file_path: "/proj/README.md", content: "c" })).detail, "README.md");
  assert.equal(ev(pre("NotebookEdit", { notebook_path: "/proj/nb/analysis.ipynb", new_source: "x" })).detail, "analysis.ipynb");
});

test("detail: a file's name with date and dashes stays whole", () => {
  const name = "2026-12-19-homepage-and-agent-office-design.md";
  assert.equal(ev(pre("Read", { file_path: `/repo/docs/${name}` })).detail, name);
  assert.equal(ev(pre("Edit", { file_path: `C:\\repo\\docs\\${name}` })).detail, name);
});

test("detail: skill name", () => {
  assert.equal(ev(pre("Skill", { skill: "brainstorming", args: "secret stuff" })).detail, "brainstorming");
});

test("detail: empty for Grep, WebSearch, WebFetch, AskUserQuestion, MCP tools", () => {
  assert.equal(ev(pre("Grep", { pattern: "password", path: "/x" })).detail, "");
  assert.equal(ev(pre("WebSearch", { query: "my secret query" })).detail, "");
  assert.equal(ev(pre("WebFetch", { url: "https://example.com/x", prompt: "p" })).detail, "");
  assert.equal(ev(pre("AskUserQuestion", { questions: [{ question: "Which?", header: "h" }] })).detail, "");
  assert.equal(ev(pre("mcp__k3s__list_pods", { namespace: "kube-system", description: "x" })).detail, "");
});

test("detail: also set on PostToolUse and PermissionRequest", () => {
  const e = ev({ ...pre("Bash", { command: "x", description: "Build it" }), hook_event_name: "PostToolUse", tool_response: { stdout: "o" } });
  assert.equal(e.detail, "Build it");
  assert.equal(e.event, "PostToolUse");
  const p = ev({ ...pre("Bash", { command: "x", description: "Deploy" }), hook_event_name: "PermissionRequest" });
  assert.equal(p.detail, "Deploy");
});

// ---------- task ----------

test("task: session_title", () => {
  assert.equal(ev({ session_id: "s", hook_event_name: "SessionStart", session_title: "Fix the login bug" }).task, "Fix the login bug");
  assert.equal(ev({ session_id: "s", hook_event_name: "UserPromptSubmit", prompt: "hello", session_title: "Named" }).task, "Named");
});

test("task: intro of update_plan, subject of TaskCreate, in_progress entry of TodoWrite", () => {
  assert.equal(ev(pre("mcp__ccd_turn__update_plan", { intro: "Plan the office", steps: ["a"] })).task, "Plan the office");
  assert.equal(ev(pre("TaskCreate", { subject: "Write the hook", description: "long" })).task, "Write the hook");
  const todos = [
    { content: "Done thing", status: "completed", activeForm: "Doing done" },
    { content: "Current thing", status: "in_progress", activeForm: "Doing current" },
    { content: "Later thing", status: "pending", activeForm: "Doing later" },
  ];
  assert.equal(ev(pre("TodoWrite", { todos })).task, "Current thing");
  assert.equal(ev(pre("TodoWrite", { todos: [todos[0]] })).task, "");
  assert.equal(ev(pre("TodoWrite", { todos: "nope" })).task, "");
});

test("task: empty when the session has none", () => {
  assert.equal(ev({ session_id: "s", hook_event_name: "UserPromptSubmit", prompt: "my prompt" }).task, "");
});

// ---------- helper ----------

test("helper: type of an Agent call, general-purpose without one", () => {
  assert.equal(ev(pre("Agent", { description: "d", subagent_type: "scout" })).helper, "scout");
  assert.equal(ev(pre("Agent", { description: "d" })).helper, "general-purpose");
  assert.equal(ev(pre("Bash", { description: "d", subagent_type: "scout" })).helper, "");
});

// ---------- clean ----------

test("clean: links, addresses, emails", () => {
  assert.equal(clean("see https://example.com/a?b=1 now"), "see [link] now");
  assert.equal(clean("open http://192.0.2.7:8080/x"), "open [link]");
  assert.equal(clean("ftp://host/file"), "[link]");
  assert.equal(clean("host 192.0.2.44 is down"), "host [address] is down");
  assert.equal(clean("ping 2001:db8::1 ok"), "ping [address] ok");
  assert.equal(clean("full 2001:db8:0:0:0:0:0:1 ok"), "full [address] ok");
  assert.equal(clean("mail me@example.com please"), "mail [email] please");
});

test("clean: times, versions and ordinary text stay", () => {
  assert.equal(clean("at 12:30:45 today"), "at 12:30:45 today");
  assert.equal(clean("Run the tests and/or the linter"), "Run the tests and/or the linter");
  assert.equal(clean("version 1.2.3 of std::vector"), "version 1.2.3 of std::vector");
  assert.equal(clean("Fix the login bug"), "Fix the login bug");
});

test("clean: key-like strings", () => {
  assert.equal(clean(`token ${"a1".repeat(12)} end`), "token [hidden] end");
  assert.equal(clean(`x ${"ab-cd_".repeat(4)}9 y`), "x [hidden] y");
  // only letters, or only digits: stays
  assert.equal(clean(`word ${"a".repeat(30)}`), `word ${"a".repeat(30)}`);
  assert.equal(clean(`n ${"1".repeat(30)}`), `n ${"1".repeat(30)}`);
  // 23 characters: stays
  assert.equal(clean("a1".repeat(11) + "a"), "a1".repeat(11) + "a");
  // well-known key shapes
  assert.equal(clean("key ghp_" + "Ab1".repeat(8)), "key [hidden]");
});

test("clean: full paths become their last part", () => {
  assert.equal(clean("edit C:\\Users\\me\\code\\app.py now"), "edit app.py now");
  assert.equal(clean("edit C:/Users/me/code/app.py now"), "edit app.py now");
  assert.equal(clean("read /home/node/Homelab/README.md"), "read README.md");
  assert.equal(clean("see ~/.claude/settings.json."), "see settings.json.");
  assert.equal(clean("share \\\\server\\share\\dir\\file.txt"), "share file.txt");
});

test("clean: a file name with date does not stay in plain text", () => {
  assert.equal(clean("2026-12-19-homepage-and-agent-office-design.md"), "[hidden].md");
  assert.equal(clean("2026-12-19-homepage-and-agent-office-design.md", { file: true }), "2026-12-19-homepage-and-agent-office-design.md");
});

test("clean: line breaks become spaces, non-text gives empty", () => {
  assert.equal(clean("a\nb\r\nc\t d"), "a b c d");
  assert.equal(clean(undefined), "");
  assert.equal(clean(42), "");
  assert.equal(clean(null), "");
});

test("clean is applied to detail and task", () => {
  const e = ev({
    ...pre("Bash", { description: "Fetch https://example.com/x from 192.0.2.9" }),
    session_title: "Mail me@example.com about C:\\a\\b\\c.txt",
  });
  assert.equal(e.detail, "Fetch [link] from [address]");
  assert.equal(e.task, "Mail [email] about c.txt");
  const f = ev(pre("Edit", { file_path: "/x/2026-12-19-homepage-and-agent-office-design.md" }));
  assert.equal(f.detail, "2026-12-19-homepage-and-agent-office-design.md");
});

// ---------- limits ----------

test("texts are cut at their limits and on one line", () => {
  const long = "word ".repeat(100);
  const e = ev(pre("Agent", { description: long, subagent_type: "h".repeat(100) }, { agent_type: "r".repeat(100) }), {
    machine: "m".repeat(50),
    projectDir: "/x/" + "p".repeat(100),
  });
  assert.equal(e.machine.length, 32);
  assert.equal(e.role.length, 40);
  assert.equal(e.project.length, 60);
  assert.equal(e.helper.length, 40);
  assert.ok(e.detail.length <= 120 && e.detail.length >= 100);
  const t = ev({ session_id: "s", hook_event_name: "SessionStart", session_title: "a\nb ".repeat(100) });
  assert.ok(t.task.length <= 120);
  assert.ok(!/[\r\n]/.test(t.task));
  const tool = ev(pre("mcp__" + "t".repeat(200), {}));
  assert.equal(tool.tool.length, 80);
});

test("an empty machine gives null", () => {
  assert.equal(ev({ session_id: "s", hook_event_name: "Stop" }, { machine: "" }), null);
});

// ---------- nothing leaks ----------

// Put MARK in every string of a value, except at the allowed paths, which keep their value.
function fill(value, allowed, path = "") {
  if (typeof value === "string") return allowed.has(path) ? value : MARK;
  if (Array.isArray(value)) return value.map((v, i) => fill(v, allowed, path ? `${path}.${i}` : `${i}`));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = fill(v, allowed, path ? `${path}.${k}` : k);
    return out;
  }
  return value;
}

const COMMON = {
  session_id: "s",
  prompt_id: "p",
  transcript_path: "/t",
  cwd: "/c",
  scratchpad_dir: "/s",
  permission_mode: "default",
  effort: { level: "high" },
  agent_id: "a",
  agent_type: "builder",
};
const TOOL_ALLOWED = ["tool_name", "agent_type"];

// The folders of a path carry the marker too: only the last part may be sent.
const LEAKY_PATH = `/${MARK}/my ${MARK} dir/file.txt`;

const TOOLS = {
  Bash: [{ command: "c", description: "d", timeout: 1, run_in_background: false }, ["tool_input.description"]],
  PowerShell: [{ command: "c", description: "d", timeout: 1, run_in_background: false }, ["tool_input.description"]],
  Read: [{ file_path: LEAKY_PATH, offset: 1, limit: 2 }, ["tool_input.file_path"]],
  Edit: [{ file_path: LEAKY_PATH, old_string: "o", new_string: "n", replace_all: false }, ["tool_input.file_path"]],
  Write: [{ file_path: LEAKY_PATH, content: "c" }, ["tool_input.file_path"]],
  NotebookEdit: [{ notebook_path: LEAKY_PATH, cell_id: "c", new_source: "s", cell_type: "code", edit_mode: "replace" }, ["tool_input.notebook_path"]],
  Glob: [{ pattern: "p", path: "/x" }, []],
  Grep: [{ pattern: "p", path: "/x", glob: "g", output_mode: "content", "-i": true, multiline: false }, []],
  WebFetch: [{ url: "https://example.com/x", prompt: "p", offset: 3 }, []],
  WebSearch: [{ query: "q", allowed_domains: ["a.example"], blocked_domains: ["b.example"], mode: "standard" }, []],
  Agent: [{ prompt: "p", description: "d", subagent_type: "scout", model: "sonnet" }, ["tool_input.description", "tool_input.subagent_type"]],
  AskUserQuestion: [{ questions: [{ question: "q", header: "h", options: [{ label: "l", description: "d" }], multiSelect: false }], answers: { q: "a" } }, []],
  ExitPlanMode: [{ plan: "p", planFilePath: "/x/plan.md" }, []],
  Skill: [{ skill: "brainstorming", args: "a" }, ["tool_input.skill"]],
  TodoWrite: [{ todos: [{ content: "c0", status: "completed", activeForm: "f0" }, { content: "c1", status: "in_progress", activeForm: "f1" }, { content: "c2", status: "pending", activeForm: "f2" }] }, ["tool_input.todos.1.content", "tool_input.todos.0.status", "tool_input.todos.1.status", "tool_input.todos.2.status"]],
  TaskCreate: [{ subject: "s", description: "d", activeForm: "a" }, ["tool_input.subject"]],
  mcp__ccd_turn__update_plan: [{ intro: "i", steps: [{ text: "t" }] }, ["tool_input.intro"]],
  mcp__k3s__list_pods: [{ namespace: "n", only_problems: true }, []],
  SubagentHandback: [{ message: "m" }, []],
};

const EVENT_ONLY = {
  SessionStart: [{ source: "startup", model: "m", session_title: "t", agent_type: "builder" }, ["session_title"]],
  UserPromptSubmit: [{ prompt: "p", session_title: "t", attachments: [{ type: "image", media_type: "image/png", file_path: "/x.png" }] }, ["session_title"]],
  Notification: [{ message: "m", title: "t", notification_type: "permission_prompt" }, ["notification_type"]],
  Stop: [{ stop_hook_active: false, last_assistant_message: "m" }, []],
  StopFailure: [{ error: "e", error_details: "d", last_assistant_message: "m" }, []],
  Interrupt: [{ source: "user", reason: "stop", via: "terminal" }, []],
  SubagentStart: [{}, []],
  SubagentStop: [{ stop_hook_active: false, agent_transcript_path: "/x", last_assistant_message: "m" }, []],
  SessionEnd: [{ reason: "other" }, []],
};

function leakCheck(label, input, allowed) {
  const filled = fill(input, new Set([...allowed, "hook_event_name", ...TOOL_ALLOWED]));
  // names and codes that the script has to read as they are
  filled.hook_event_name = input.hook_event_name;
  if ("tool_name" in input) filled.tool_name = input.tool_name;
  if ("notification_type" in input) filled.notification_type = input.notification_type;
  const e = toEvent(filled, { machine: "pc", now: NOW, home: "/h", projectDir: "/work/my-app" });
  assert.ok(e, `${label}: no event`);
  assert.ok(!JSON.stringify(e).includes(MARK), `${label} leaks: ${JSON.stringify(e)}`);
  return e;
}

test("nothing leaks: every event", () => {
  for (const [name, [fields, allowed]] of Object.entries(EVENT_ONLY)) {
    leakCheck(name, { ...COMMON, hook_event_name: name, ...fields }, allowed);
  }
});

test("nothing leaks: every tool, in every event that carries a tool", () => {
  for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest"]) {
    for (const [tool, [input, allowed]] of Object.entries(TOOLS)) {
      const extra = {
        PreToolUse: { tool_use_id: "t" },
        PostToolUse: { tool_use_id: "t", tool_response: { stdout: "o", content: [{ type: "text", text: "x" }], bashEditDiff: { changedFiles: ["/a/b"] } }, duration_ms: 3 },
        PostToolUseFailure: { tool_use_id: "t", error: "e", is_interrupt: false },
        PermissionRequest: { permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "r" }] }] },
      }[event];
      const mcp = tool.startsWith("mcp__") ? { mcp_server: { name: "n", source: "user" } } : {};
      leakCheck(`${event}/${tool}`, { ...COMMON, hook_event_name: event, tool_name: tool, tool_input: input, ...extra, ...mcp }, [...allowed]);
    }
  }
});

test("nothing leaks: the allowed fields do come through", () => {
  const e = leakCheck("Agent", { ...COMMON, hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: TOOLS.Agent[0] }, TOOLS.Agent[1]);
  assert.equal(e.detail, "d");
  assert.equal(e.helper, "scout");
  const t = leakCheck("TodoWrite", { ...COMMON, hook_event_name: "PreToolUse", tool_name: "TodoWrite", tool_input: TOOLS.TodoWrite[0] }, TOOLS.TodoWrite[1]);
  assert.equal(t.task, "c1");
});

// ---------- readAgent ----------

test("readAgent: four fields, with and without quotes", () => {
  const plain = readAgent("---\nname: log-detective\ndescription: Reads logs and explains what went wrong. More text.\ncolor: cyan\nhat: chef\n---\nBody\n");
  assert.deepEqual(plain, { name: "log-detective", about: "Reads logs and explains what went wrong", color: "cyan", hat: "chef" });
  const quoted = readAgent(`---\nname: "log-detective"\ndescription: 'Reads logs. Second.'\ncolor: 'blue'\nhat: "cap"\n---\n`);
  assert.deepEqual(quoted, { name: "log-detective", about: "Reads logs", color: "blue", hat: "cap" });
});

test("readAgent: description in double quotes over several lines, and blocks", () => {
  const multi = readAgent('---\nname: a\ndescription: "Reviews the code\n  and the tests. Second sentence."\n---\n');
  assert.equal(multi.about, "Reviews the code and the tests");
  const folded = readAgent("---\nname: a\ndescription: >\n  Explains what is being\n  built and how. Next.\ncolor: green\n---\n");
  assert.equal(folded.about, "Explains what is being built and how");
  assert.equal(folded.color, "green");
  const literal = readAgent("---\nname: a\ndescription: |\n  Looks things up. Rest\n  of the text.\n---\n");
  assert.equal(literal.about, "Looks things up");
  const dashed = readAgent("---\nname: a\ndescription: >-\n  Folded text here\n---\n");
  assert.equal(dashed.about, "Folded text here");
});

test("readAgent: escaped and literal \\n end the sentence", () => {
  const q = readAgent('---\nname: a\ndescription: "Does the thing\\nExamples: foo"\n---\n');
  assert.equal(q.about, "Does the thing");
  const p = readAgent("---\nname: a\ndescription: Does the thing\\n<example>foo</example>\n---\n");
  assert.equal(p.about, "Does the thing");
});

test("readAgent: leading phrase is dropped and the first letter is a capital", () => {
  const a = readAgent("---\nname: a\ndescription: Use this agent when the user asks for a review. Else.\n---\n");
  assert.equal(a.about, "Asks for a review");
  const b = readAgent("---\nname: a\ndescription: reads logs\n---\n");
  assert.equal(b.about, "Reads logs");
});

test("readAgent: e.g. does not end the sentence", () => {
  const a = readAgent("---\nname: a\ndescription: Checks things, e.g. logs and events. Done.\n---\n");
  assert.equal(a.about, "Checks things, e.g. logs and events");
});

test("readAgent: long about ends with an ellipsis and stays within 120", () => {
  const a = readAgent(`---\nname: a\ndescription: ${"word ".repeat(60).trim()}.\n---\n`);
  assert.ok(a.about.length <= 120);
  assert.ok(a.about.endsWith("…"));
  const exact = readAgent(`---\nname: a\ndescription: ${"x".repeat(120)}\n---\n`);
  assert.equal(exact.about.length, 120);
  assert.ok(!exact.about.endsWith("…"));
});

test("readAgent: about is cleaned", () => {
  const a = readAgent("---\nname: a\ndescription: Watches https://example.com and mails me@example.com\n---\n");
  assert.equal(a.about, "Watches [link] and mails [email]");
});

test("readAgent: unknown color or hat becomes empty; missing ones are empty", () => {
  const a = readAgent("---\nname: a\ndescription: d\ncolor: magenta\nhat: tophat\n---\n");
  assert.equal(a.color, "");
  assert.equal(a.hat, "");
  const b = readAgent("---\nname: a\ndescription: d\n---\n");
  assert.equal(b.color, "");
  assert.equal(b.hat, "");
  for (const c of "red blue green yellow purple orange pink cyan".split(" ")) {
    assert.equal(readAgent(`---\nname: a\ndescription: d\ncolor: ${c}\n---\n`).color, c);
  }
  for (const h of "none cap helmet glasses graduation beanie headphones crown chef bow".split(" ")) {
    assert.equal(readAgent(`---\nname: a\ndescription: d\nhat: ${h}\n---\n`).hat, h);
  }
});

test("readAgent: null without name, description or top part", () => {
  assert.equal(readAgent("---\ndescription: d\n---\n"), null);
  assert.equal(readAgent("---\nname: a\n---\n"), null);
  assert.equal(readAgent("---\nname: a\ndescription:\n---\n"), null);
  assert.equal(readAgent("just text\nname: a\ndescription: d\n"), null);
  assert.equal(readAgent("---\nname: a\ndescription: d\n"), null);
  assert.equal(readAgent(""), null);
  assert.equal(readAgent(undefined), null);
});

test("readAgent: Windows line endings and a BOM make no difference", () => {
  const unix = "---\nname: a\ndescription: >\n  Folded text. Two.\ncolor: red\nhat: bow\n---\nBody\n";
  const want = readAgent(unix);
  assert.deepEqual(readAgent(unix.replace(/\n/g, "\r\n")), want);
  assert.deepEqual(readAgent("\uFEFF" + unix), want);
  assert.equal(want.color, "red");
});

test("readAgent: nothing leaks", () => {
  const text = [
    "---",
    "name: scout",
    `description: Finds files. ${MARK} second sentence.`,
    "color: blue",
    "hat: cap",
    `tools: Read, ${MARK}`,
    `model: ${MARK}`,
    `other: "${MARK}"`,
    "block: |",
    `  ${MARK}`,
    "---",
    `Instructions: ${MARK}`,
    `name: ${MARK}`,
  ].join("\n");
  const a = readAgent(text);
  assert.deepEqual(a, { name: "scout", about: "Finds files", color: "blue", hat: "cap" });
  assert.ok(!JSON.stringify(a).includes(MARK));
  const b = readAgent(`---\nname: scout\ndescription: "Finds files.\\nExamples ${MARK}"\n---\n`);
  assert.ok(!JSON.stringify(b).includes(MARK));
  const c = readAgent(`---\nname: scout\ndescription: >\n  Finds files.\n  ${MARK}\ncolor: red\n---\n`);
  assert.ok(!JSON.stringify(c).includes(MARK));
  assert.equal(c.color, "red");
});

// ---------- readTeam ----------

function tmp() {
  return mkdtempSync(join(tmpdir(), "office-hook-test-"));
}
const agentText = (name, extra = "") => `---\nname: ${name}\ndescription: Does ${name} things.\n${extra}---\nBody ${MARK}\n`;
function waitNextTick(path) {
  // Wait until the clock is past the file's creation time, so the next file is newer.
  const born = statSync(path).birthtimeMs;
  while (Date.now() <= born + 2) { /* spin a few milliseconds */ }
}
function put(dir, rel, text) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  waitNextTick(p);
  return p;
}

test("readTeam: oldest first, subfolders included, only .md", () => {
  const d = tmp();
  try {
    put(d, "zeta.md", agentText("zeta"));
    put(d, "sub/deeper/alpha.md", agentText("alpha"));
    put(d, "notes.txt", agentText("ignored"));
    put(d, "mid.md", agentText("mid"));
    const team = readTeam(d);
    assert.deepEqual(team.map((a) => a.name), ["zeta", "alpha", "mid"]);
    assert.ok(!JSON.stringify(team).includes(MARK));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("orderTeamFiles: by creation, then by name", () => {
  const out = orderTeamFiles([
    { time: 5, agent: { name: "b" } },
    { time: 1, agent: { name: "z" } },
    { time: 5, agent: { name: "a" } },
  ]);
  assert.deepEqual(out.map((x) => x.agent.name), ["z", "a", "b"]);
});

test("readTeam: at most 40", () => {
  const d = tmp();
  try {
    for (let i = 0; i < 45; i++) writeFileSync(join(d, `a${String(i).padStart(2, "0")}.md`), agentText(`a${String(i).padStart(2, "0")}`));
    const team = readTeam(d);
    assert.equal(team.length, 40);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("readTeam: only the first 16 KB of a file are read", () => {
  const d = tmp();
  try {
    const head = `---\nname: big\ndescription: Fits.\n---\n`;
    writeFileSync(join(d, "big.md"), head + "x".repeat(40000) + `\n---\nname: ${MARK}\n`);
    // description in the top part sits beyond the first 16 KB: nothing usable
    writeFileSync(join(d, "late.md"), `---\nname: late\n${"# c\n".repeat(5000)}description: Late.\n---\n`);
    const team = readTeam(d);
    assert.deepEqual(team.map((a) => a.name), ["big"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("readTeam: missing folder gives an empty list; unreadable and bad files are skipped", () => {
  assert.deepEqual(readTeam(join(tmpdir(), "office-hook-does-not-exist-" + process.pid)), []);
  const d = tmp();
  try {
    put(d, "good.md", agentText("good"));
    mkdirSync(join(d, "folder.md")); // a folder named like a file: cannot be read as one
    put(d, "bad.md", "no top part here");
    assert.deepEqual(readTeam(d).map((a) => a.name), ["good"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// ---------- the program ----------

function listen(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        requests.push({
          at: Date.now(),
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          type: req.headers["content-type"],
          body: Buffer.concat(chunks).toString(),
        });
        handler(req, res);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, requests, port: server.address().port }));
  });
}
const close = (s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); });

function run({ port, input, token = "TOKEN-for-tests", tokenFile, env = {}, agentsDir, machine = "pc", script = SCRIPT }) {
  return new Promise((resolve) => {
    const args = [script, "--url", `http://127.0.0.1:${port}`, "--machine", machine, "--token-file", tokenFile];
    if (agentsDir) args.push("--agents-dir", agentsDir);
    const started = Date.now();
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out, ms: Date.now() - started }));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

function setup() {
  const dir = tmp();
  const tokenFile = join(dir, "token");
  writeFileSync(tokenFile, "TOKEN-for-tests\n");
  const agentsDir = join(dir, "agents");
  mkdirSync(agentsDir);
  writeFileSync(join(agentsDir, "scout.md"), agentText("scout", "color: blue\nhat: cap\n"));
  return { dir, tokenFile, agentsDir };
}

const freePort = () =>
  new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });

test("program: one POST with the right header; no PUT for a tool event", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 204; res.end(); });
  try {
    const r = await run({
      port: srv.port, tokenFile, agentsDir,
      input: { session_id: "s1", cwd: "/x/y", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: `echo ${MARK}`, description: "Say hi" } },
      env: { CLAUDE_PROJECT_DIR: "/work/Homelab" },
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(srv.requests.length, 1);
    const q = srv.requests[0];
    assert.equal(q.method, "POST");
    assert.equal(q.url, "/api/events");
    assert.equal(q.auth, "Bearer TOKEN-for-tests");
    assert.match(q.type, /application\/json/);
    const body = JSON.parse(q.body);
    assert.equal(body.machine, "pc");
    assert.equal(body.project, "Homelab");
    assert.equal(body.detail, "Say hi");
    assert.ok(Math.abs(body.at - Date.now()) < 5000);
    assert.ok(!q.body.includes(MARK));
    assert.ok(Buffer.byteLength(q.body) <= 4096);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const event of ["SessionStart", "UserPromptSubmit"]) {
  test(`program: ${event} also sends the team, at the same time`, async () => {
    const { dir, tokenFile, agentsDir } = setup();
    const srv = await listen((req, res) => { setTimeout(() => { res.statusCode = 204; res.end(); }, 800); });
    try {
      const r = await run({
        port: srv.port, tokenFile, agentsDir,
        input: { session_id: "s1", cwd: "/x/y", hook_event_name: event, prompt: `hello ${MARK}` },
      });
      assert.equal(r.code, 0);
      assert.equal(r.out, "");
      assert.equal(srv.requests.length, 2);
      const post = srv.requests.find((q) => q.method === "POST");
      const put = srv.requests.find((q) => q.method === "PUT");
      assert.equal(post.url, "/api/events");
      assert.equal(put.url, "/api/team");
      assert.equal(put.auth, "Bearer TOKEN-for-tests");
      const team = JSON.parse(put.body);
      assert.equal(team.machine, "pc");
      assert.deepEqual(team.agents, [{ name: "scout", about: "Does scout things", color: "blue", hat: "cap" }]);
      assert.ok(Math.abs(post.at - put.at) < 300, "sent one after the other");
      assert.ok(r.ms < 2500, `took ${r.ms} ms`);
      assert.ok(!put.body.includes(MARK) && !post.body.includes(MARK));
    } finally {
      await close(srv.server);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("program: ends fast, with code 0 and no output, when the server is missing", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  try {
    const port = await freePort();
    const r = await run({ port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "SessionStart", cwd: "/a" } });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: ends in time when the server never answers", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen(() => { /* never answer */ });
  try {
    const r = await run({ port: srv.port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "SessionStart", cwd: "/a" } });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.ok(r.ms >= 1500, `gave up too early: ${r.ms} ms`);
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
    assert.equal(srv.requests.length, 2);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: server error 500 gives code 0 and no output", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 500; res.end("boom " + MARK); });
  try {
    const r = await run({ port: srv.port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "UserPromptSubmit", cwd: "/a" } });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.ok(r.ms < 3000);
    assert.equal(srv.requests.length, 2);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: missing token file gives code 0, no output, no request", async () => {
  const { dir, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 204; res.end(); });
  try {
    const r = await run({ port: srv.port, tokenFile: join(dir, "no-such-token"), agentsDir, input: { session_id: "s", hook_event_name: "Stop" } });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(srv.requests.length, 0);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: input that isn't JSON gives code 0, no output, no request", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 204; res.end(); });
  try {
    for (const input of ["not json at all", "", "[1,2", "null", "42"]) {
      const r = await run({ port: srv.port, tokenFile, agentsDir, input });
      assert.equal(r.code, 0);
      assert.equal(r.out, "");
    }
    assert.equal(srv.requests.length, 0);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: events that send nothing make no request (web-fetch helper, other notifications)", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 204; res.end(); });
  try {
    await run({ port: srv.port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {}, agent_id: "a", agent_type: "web-fetch" } });
    await run({ port: srv.port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "Notification", notification_type: "idle_prompt" } });
    assert.equal(srv.requests.length, 0);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("program: the token never shows in output, also when the request fails", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  try {
    const port = await freePort();
    const r = await run({ port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "Stop" } });
    assert.ok(!r.out.includes("TOKEN-for-tests"));
    assert.equal(r.out, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- the files ----------

test("settings-example.json is valid and follows the brief", async () => {
  const { readFileSync } = await import("node:fs");
  const s = JSON.parse(readFileSync(join(HERE, "settings-example.json"), "utf8"));
  const events = "SessionStart UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure PermissionRequest Notification Stop StopFailure Interrupt SubagentStart SubagentStop SessionEnd".split(" ");
  assert.deepEqual(Object.keys(s.hooks).sort(), [...events].sort());
  for (const name of events) {
    const groups = s.hooks[name];
    assert.equal(groups.length, 1, name);
    const h = groups[0].hooks[0];
    assert.equal(h.type, "command");
    assert.equal(h.command, "node");
    assert.ok(Array.isArray(h.args) && h.args.length > 0);
    assert.match(h.args[0], /^C:\/Users\/YOU\/\.claude\/agent-office\//);
    assert.ok(h.args.includes("--url") && h.args.includes("--machine") && h.args.includes("--token-file"));
    assert.ok(!JSON.stringify(h).includes("~"));
    if (name === "SessionEnd") {
      assert.equal(h.async, undefined);
      assert.equal(h.timeout, 1);
    } else if (name === "Interrupt") {
      assert.equal(h.async, undefined);
      assert.equal(h.timeout, 3);
    } else {
      assert.equal(h.async, true, name);
    }
  }
  assert.equal(s.hooks.Notification[0].matcher, "permission_prompt");
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(JSON.stringify(s)), "no IP address");
});


// ======================================================================
// Fix round
// ======================================================================

// ---------- 3: started through a link ----------

test("program: works when started through a link (a ConfigMap folder in a pod)", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const srv = await listen((req, res) => { res.statusCode = 204; res.end(); });
  try {
    const link = join(dir, "linked-hook");
    symlinkSync(HERE, link, "junction");
    const r = await run({
      port: srv.port, tokenFile, agentsDir, script: join(link, "office-hook.mjs"),
      input: { session_id: "s1", cwd: "/x/y", hook_event_name: "Stop" },
    });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(srv.requests.length, 1);
  } finally {
    await close(srv.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 4: clean lets nothing through ----------

test("clean: bare addresses, ports, wrapped links", () => {
  assert.equal(clean("Fetch github.com/jane/private-repo/issues/4"), "Fetch [link]");
  assert.equal(clean("Call api.example.com:8443/v1/users?id=7"), "Call [link]");
  assert.equal(clean("See _https://example.com/secret_ now"), "See _[link] now");
});

test("clean: host:path, user@host:path", () => {
  const a = clean("Copy k3s.yaml from node1:/etc/rancher/k3s/k3s.yaml");
  assert.ok(!/rancher|etc/.test(a), a);
  assert.ok(a.endsWith("k3s.yaml"), a);
  const b = clean("jane@192.0.2.5:/home/jane/private/plan.txt");
  assert.ok(!/jane|192|private|home/.test(b), b);
  assert.ok(b.endsWith("plan.txt"), b);
});

test("clean: Windows path with spaces, quoted Unix path with spaces, UNC with spaces", () => {
  const a = clean("Read C:\\Users\\Jane Doe\\Documents\\secret plan.docx");
  assert.ok(!/Users|Jane|Documents/.test(a), a);
  assert.ok(a.endsWith("plan.docx"), a);
  const b = clean('"/home/jane/my stuff/secret/plan.txt"');
  assert.ok(!/home|jane|stuff|secret/.test(b), b);
  assert.ok(b.includes("plan.txt"), b);
  const c = clean("\\\\nas\\jane docs\\secret\\x.txt");
  assert.ok(!/nas|jane|docs|secret/.test(c), c);
  assert.ok(c.includes("x.txt"), c);
});

test("clean: an address stuck to letters", () => {
  const a = clean("ip192.0.2.1 and v192.0.2.1");
  assert.ok(!a.includes("192"), a);
  assert.ok(a.includes("and"));
});

test("clean: ordinary sentences stay readable", () => {
  assert.equal(clean("Compare builder and/or reviewer"), "Compare builder and/or reviewer");
  assert.equal(clean("Run tests 3/4"), "Run tests 3/4");
  assert.equal(clean("Update v1.2.3 to v1.3.0"), "Update v1.2.3 to v1.3.0");
  assert.equal(clean("Fix Dockerfile, README.md and app/main.py"), "Fix Dockerfile, README.md and app/main.py");
});

// ---------- 5: long texts do not block ----------

const SHAPES = {
  letters: "a".repeat(200000),
  dashes: "a-".repeat(100000),
  dots: "a.".repeat(100000),
  dotsThenX: ".".repeat(200000) + "x",
};
for (const [shape, big] of Object.entries(SHAPES)) {
  test(`speed: a 200 KB text of shape '${shape}' is cleaned quickly`, () => {
    const t0 = Date.now();
    clean(big);
    const e = ev(pre("Bash", { command: "c", description: big }));
    assert.ok(e.detail.length <= 120);
    const a = readAgent(`---\nname: a\ndescription: ${big.slice(0, 15000)}\n---\n`);
    assert.ok(a === null || a.about.length <= 120);
    const ms = Date.now() - t0;
    assert.ok(ms < 1500, `took ${ms} ms`);
  });
}

test("speed: the raw text is cut before cleaning, without splitting a character", () => {
  const out = clean("a ".repeat(1500) + "x".repeat(1998 - 0) + "\u{1F600}".repeat(5));
  assert.ok(out.isWellFormed());
  const edge = "y".repeat(1999) + "\u{1F600}";
  assert.ok(clean(edge).isWellFormed());
});

// ---------- 6: name lookups ----------

test("program source sets short name-lookup limits at the start of main", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(src, /process\.env\.RES_OPTIONS\s*=\s*"timeout:1 attempts:1 ndots:1"/);
});

// ---------- 7: names are not free texts ----------

test("names keep their shape: tool, helper, role, project, agent name", () => {
  const e = ev(pre("mcp__k3s__list_workloads", {}, { agent_type: "k8s-cluster-manifest-reviewer" }), { projectDir: "/w/2026-12-19-homepage-redesign-work" });
  assert.equal(e.tool, "mcp__k3s__list_workloads");
  assert.equal(e.role, "k8s-cluster-manifest-reviewer");
  assert.equal(e.project, "2026-12-19-homepage-redesign-work");
  const h = ev(pre("Agent", { description: "d", subagent_type: "k8s-cluster-manifest-reviewer" }));
  assert.equal(h.helper, "k8s-cluster-manifest-reviewer");
  const a = readAgent("---\nname: k8s-cluster-manifest-reviewer\ndescription: Reviews things.\n---\n");
  assert.equal(a.name, "k8s-cluster-manifest-reviewer");
  assert.equal(a.name, h.helper);
});

test("names are one line and cut at their limit", () => {
  const e = ev(pre("Agent", { description: "d", subagent_type: "a\nb c".repeat(30) }, { agent_type: "r\r\ns".repeat(30) }));
  assert.ok(!/[\r\n]/.test(e.helper + e.role));
  assert.ok(e.helper.length <= 40 && e.role.length <= 40);
});

// ---------- 8: no split emoji ----------

test("about with an emoji at the cut stays well formed", () => {
  const a = readAgent(`---\nname: a\ndescription: ${"x ".repeat(59)}\u{1F600}\u{1F600}\u{1F600} tail\n---\n`);
  assert.ok(a.about.isWellFormed(), "split character");
  assert.ok(a.about.length <= 120);
  assert.ok(a.about.endsWith("\u2026"));
  for (let pad = 114; pad < 122; pad++) {
    const b = readAgent(`---\nname: a\ndescription: ${"x".repeat(pad)}\u{1F600}\u{1F600} tail\n---\n`);
    assert.ok(b.about.isWellFormed(), `pad ${pad}`);
    assert.ok(b.about.length <= 120);
  }
});

test("a lone surrogate never comes out of toEvent or readAgent", () => {
  const e = ev(pre("Bash", { description: "bad \ud800 text" }, { agent_type: "r\ud800" }));
  assert.ok(JSON.stringify(e) && e.detail.isWellFormed() && e.role.isWellFormed());
  const a = readAgent("---\nname: n\ud800\ndescription: d\udc00\n---\n");
  assert.ok(a.name.isWellFormed() && a.about.isWellFormed());
});

// ---------- 10: importing does nothing ----------

test("importing the script registers no process handlers", () => {
  const url = new URL("./office-hook.mjs", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)}); console.log(process.listenerCount("uncaughtException"), process.listenerCount("unhandledRejection"));`], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "0 0");
});

// ---------- 11: no redirects ----------

test("program: an answer that redirects sends the event nowhere else", async () => {
  const { dir, tokenFile, agentsDir } = setup();
  const other = await listen((req, res) => { res.statusCode = 204; res.end(); });
  const srv = await listen((req, res) => {
    res.statusCode = 307;
    res.setHeader("location", `http://127.0.0.1:${other.port}${req.url}`);
    res.end();
  });
  try {
    const r = await run({ port: srv.port, tokenFile, agentsDir, input: { session_id: "s", hook_event_name: "UserPromptSubmit", cwd: "/a" } });
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(srv.requests.length, 2);
    assert.equal(other.requests.length, 0);
  } finally {
    await close(srv.server);
    await close(other.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 1 and 2: new-token.ps1 with a fake kubectl ----------

const PS_SCRIPT = join(HERE, "new-token.ps1");
const STUB = `
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const a = process.argv.slice(2);
const state = process.env.STUB_STATE;
appendFileSync(join(state, "log"), a.join(" ") + "\\n");
if (a[0] === "config" && a[1] === "current-context") {
  if (process.env.STUB_NO_CONTEXT) { console.error("error: current-context is not set"); process.exit(1); }
  console.log("fake-context");
  process.exit(0);
}
if (a[0] === "get" && a[1] === "namespace") {
  if (existsSync(join(state, "ns"))) process.exit(0);
  console.error('Error from server (NotFound): namespaces "agent-office" not found');
  process.exit(1);
}
if (a[0] === "create" && a[1] === "namespace") { writeFileSync(join(state, "ns"), "x"); console.log("namespace/agent-office created"); process.exit(0); }
if (a[0] === "create" && a[1] === "secret") {
  const f = a.find((x) => x.startsWith("--from-file=")).split("=").slice(2).join("=");
  console.error("Warning: a mere warning from create");
  process.stdout.write("data:\\n  OFFICE_TOKEN: " + readFileSync(f).toString("base64") + "\\n");
  process.exit(0);
}
if (a[0] === "apply") {
  const ns = a[a.indexOf("-n") + 1];
  let body = "";
  if (process.env.STUB_HANG_APPLY) { writeFileSync(join(state, "hanging"), "x"); setTimeout(() => process.exit(1), 15000); }
  process.stdin.on("data", (c) => (body += c));
  process.stdin.on("end", () => {
    if (process.env.STUB_HANG_APPLY) return;
    if (process.env.STUB_FAIL_APPLY || process.env.STUB_FAIL_APPLY_NS === ns) { console.error("error: rejected " + body); process.exit(1); }
    writeFileSync(join(state, "applied-" + ns), body);
    console.error("Warning: resource secrets/agent-office-token is missing the last-applied annotation");
    console.log("secret/agent-office-token configured");
    process.exit(0);
  });
} else process.exit(0);
`;

// Windows has the variable as "Path": set it under that exact name.
function envWithPath(path, extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
  env.Path = path;
  return env;
}

// The old behaviour (token kept on this PC) needs -KeepOnThisPc; pass [] for the default.
function runPs(dir, state, stubDir, extraEnv = {}, extraArgs = ["-KeepOnThisPc"]) {
  return spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT, "-Directory", dir, ...extraArgs], {
    encoding: "utf8",
    env: envWithPath(`${stubDir};${process.env.Path || process.env.PATH}`, { STUB_STATE: state, ...extraEnv }),
  });
}
function aclOf(file) {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", `$a=Get-Acl -LiteralPath '${file}'; $a.AreAccessRulesProtected; @($a.Access).Count; ($a.Access | ForEach-Object { $_.IdentityReference.ToString() })`], { encoding: "utf8" });
  const [prot, count, ...ids] = r.stdout.trim().split(/\r?\n/);
  return { protected: prot === "True", count: Number(count), ids };
}

test("new-token.ps1: two runs in a row with a fake kubectl", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const stubDir = join(root, "stub");
    const state = join(root, "state");
    mkdirSync(stubDir);
    mkdirSync(state);
    writeFileSync(join(stubDir, "stub.mjs"), STUB);
    writeFileSync(join(stubDir, "kubectl.cmd"), '@echo off\r\nnode "%~dp0stub.mjs" %*\r\n');
    const dir = join(root, "office");
    const tokenFile = join(dir, "token");
    let previous = "";
    for (const run of [1, 2]) {
      const r = runPs(dir, state, stubDir);
      const where = `run ${run}: status ${r.status}, out ${r.stdout}, err ${r.stderr}`;
      assert.equal(r.status, 0, where);
      const token = readFileSync(tokenFile, "utf8");
      assert.match(token, /^[0-9a-f]{64}$/, where);
      assert.notEqual(token, previous, where);
      previous = token;
      assert.ok(!(r.stdout + r.stderr).includes(token), "token in output");
      assert.ok(!(r.stdout + r.stderr).includes(Buffer.from(token).toString("base64")), "token in output");
      assert.match(r.stdout, /agent-office/);
      assert.match(r.stdout, /claude-code/);
      const acl = aclOf(tokenFile);
      assert.ok(acl.protected, where);
      assert.equal(acl.count, 1, where);
      assert.ok(acl.ids[0].toLowerCase().endsWith("\\" + os_user().toLowerCase()), acl.ids.join());
      for (const ns of ["agent-office", "claude-code"]) {
        const applied = readFileSync(join(state, `applied-${ns}`), "utf8");
        assert.ok(applied.includes(Buffer.from(token).toString("base64")), `${ns}: secret has the new token (${where})`);
      }
      assert.deepEqual(readdirSync(dir), ["token"], "no leftover files");
    }
    const log = readFileSync(join(state, "log"), "utf8");
    assert.equal((log.match(/create namespace/g) || []).length, 1, "namespace is created once");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: a failing kubectl keeps the old token and shows no token", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const stubDir = join(root, "stub");
    const state = join(root, "state");
    mkdirSync(stubDir);
    mkdirSync(state);
    writeFileSync(join(stubDir, "stub.mjs"), STUB);
    writeFileSync(join(stubDir, "kubectl.cmd"), '@echo off\r\nnode "%~dp0stub.mjs" %*\r\n');
    const dir = join(root, "office");
    const tokenFile = join(dir, "token");
    assert.equal(runPs(dir, state, stubDir).status, 0);
    const old = readFileSync(tokenFile, "utf8");
    const r = runPs(dir, state, stubDir, { STUB_FAIL_APPLY: "1" });
    assert.notEqual(r.status, 0);
    assert.equal(readFileSync(tokenFile, "utf8"), old, "old token is kept");
    assert.deepEqual(readdirSync(dir), ["token"], "no leftover files");
    const all = r.stdout + r.stderr;
    assert.ok(!all.includes(old) && !all.includes(Buffer.from(old).toString("base64")));
    // kubectl is missing: nothing is touched
    const r2 = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT, "-Directory", join(root, "other")], {
      encoding: "utf8",
      env: envWithPath(dirname(process.execPath) + ";" + (process.env.SystemRoot || "C:\\Windows") + "\\System32\\WindowsPowerShell\\v1.0"),
    });
    assert.notEqual(r2.status, 0);
    assert.ok(!existsSync(join(root, "other", "token")), "no token without kubectl");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Without -KeepOnThisPc: the token only goes into the two Secrets. TEMP points to a folder of the test, so the test sees what is left there.
function fakeKubectl(root) {
  const stubDir = join(root, "stub");
  const state = join(root, "state");
  mkdirSync(stubDir);
  mkdirSync(state);
  writeFileSync(join(stubDir, "stub.mjs"), STUB);
  writeFileSync(join(stubDir, "kubectl.cmd"), '@echo off\r\nnode "%~dp0stub.mjs" %*\r\n');
  const temp = join(root, "temp");
  mkdirSync(temp);
  return { stubDir, state, temp, env: { TEMP: temp, TMP: temp } };
}

test("new-token.ps1: without -KeepOnThisPc no token file stays, the Secrets have the token", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const dir = join(root, "office");
    const r = runPs(dir, k.state, k.stubDir, k.env, []);
    const where = `status ${r.status}, out ${r.stdout}, err ${r.stderr}`;
    assert.equal(r.status, 0, where);
    assert.ok(!existsSync(dir), "nothing is created in the token folder");
    assert.deepEqual(readdirSync(k.temp), [], "the temporary folder is gone");
    const a = readFileSync(join(k.state, "applied-agent-office"), "utf8");
    const b = readFileSync(join(k.state, "applied-claude-code"), "utf8");
    const m = a.match(/OFFICE_TOKEN: (\S+)/);
    assert.ok(m, where);
    assert.equal(a, b, "both Secrets have the same token");
    const token = Buffer.from(m[1], "base64").toString("utf8");
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.ok(!(r.stdout + r.stderr).includes(token) && !(r.stdout + r.stderr).includes(m[1]), "token in output");
    const last = r.stdout.trim().split(/\r?\n/).pop();
    assert.match(last, /no token file/i, "the last line says what happened");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: without -KeepOnThisPc the temporary file is gone after an error too", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const dir = join(root, "office");
    const r = runPs(dir, k.state, k.stubDir, { ...k.env, STUB_FAIL_APPLY: "1" }, []);
    assert.notEqual(r.status, 0);
    assert.deepEqual(readdirSync(k.temp), [], "the temporary folder is gone");
    assert.ok(!existsSync(dir), "nothing is created in the token folder");
    // kubectl missing: nothing is created either
    const r2 = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT, "-Directory", dir], {
      encoding: "utf8",
      env: envWithPath(dirname(process.execPath) + ";" + (process.env.SystemRoot || "C:\\Windows") + "\\System32\\WindowsPowerShell\\v1.0", k.env),
    });
    assert.notEqual(r2.status, 0);
    assert.deepEqual(readdirSync(k.temp), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: an old token file is not touched, and the script says it is no longer valid", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const dir = join(root, "office");
    mkdirSync(dir);
    writeFileSync(join(dir, "token"), "old-token-text");
    const r = runPs(dir, k.state, k.stubDir, k.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(dir, "token"), "utf8"), "old-token-text");
    assert.deepEqual(readdirSync(dir), ["token"]);
    assert.match(r.stdout, /no longer valid/i);
    assert.ok(!r.stdout.includes("old-token-text"));
    assert.deepEqual(readdirSync(k.temp), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: without an old token file it does not talk about one", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const r = runPs(join(root, "office"), k.state, k.stubDir, k.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /no longer valid/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Fix round 1: no token file without -KeepOnThisPc ----

test("new-token.ps1: without -KeepOnThisPc kubectl never gets a file (no --from-file)", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const r = runPs(join(root, "office"), k.state, k.stubDir, k.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readFileSync(join(k.state, "log"), "utf8");
    assert.ok(!log.includes("--from-file"), log);
    assert.match(log, /apply --server-side --force-conflicts --field-manager=new-token -n agent-office -f -/);
    assert.match(log, /annotate secret agent-office-token -n agent-office kubectl\.kubernetes\.io\/last-applied-configuration-/);
    assert.match(log, /apply --server-side --force-conflicts --field-manager=new-token -n claude-code -f -/);
    assert.match(log, /annotate secret agent-office-token -n claude-code kubectl\.kubernetes\.io\/last-applied-configuration-/);
    assert.ok(!readFileSync(join(k.state, "applied-agent-office"), "utf8").includes("namespace:"), "no namespace line: apply -n sets it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: after an error nothing token-like is shown, in either mode", { skip: process.platform !== "win32" }, () => {
  for (const args of [[], ["-KeepOnThisPc"]]) {
    const root = tmp();
    try {
      const k = fakeKubectl(root);
      const r = runPs(join(root, "office"), k.state, k.stubDir, { ...k.env, STUB_FAIL_APPLY: "1" }, args);
      assert.notEqual(r.status, 0);
      const all = r.stdout + r.stderr;
      assert.doesNotMatch(all, /OFFICE_TOKEN:|[0-9a-f]{64}|[A-Za-z0-9+\/=]{60,}/, all);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("new-token.ps1: a script killed while apply hangs leaves no file in the temp folder", { skip: process.platform !== "win32" }, async () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_SCRIPT, "-Directory", join(root, "office")], {
      env: envWithPath(`${k.stubDir};${process.env.Path || process.env.PATH}`, { STUB_STATE: k.state, STUB_HANG_APPLY: "1", ...k.env }),
      stdio: "ignore",
    });
    const t0 = Date.now();
    while (!existsSync(join(k.state, "hanging")) && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(join(k.state, "hanging")), "apply was reached");
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
    await new Promise((r) => setTimeout(r, 500));
    const found = [];
    const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); found.push(f); if (e.isDirectory()) walk(f); } };
    walk(k.temp);
    assert.deepEqual(found, [], "nothing left in the temp folder");
    assert.ok(!existsSync(join(root, "office")), "nothing in the token folder");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: it prints the kubectl context before it changes anything", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const r = runPs(join(root, "office"), k.state, k.stubDir, k.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split(/\r?\n/);
    const i = lines.findIndex((l) => l.includes("fake-context"));
    assert.ok(i >= 0, r.stdout);
    assert.ok(i < lines.findIndex((l) => /Secret agent-office-token is set/.test(l)), "before the first Secret");
    const log = readFileSync(join(k.state, "log"), "utf8");
    assert.ok(log.indexOf("config current-context") < log.indexOf("apply"), log);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: no kubectl context gives 'Nothing was changed' and no request", { skip: process.platform !== "win32" }, () => {
  const root = tmp();
  try {
    const k = fakeKubectl(root);
    const r = runPs(join(root, "office"), k.state, k.stubDir, { ...k.env, STUB_NO_CONTEXT: "1" }, []);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Nothing was changed/);
    const log = readFileSync(join(k.state, "log"), "utf8");
    assert.ok(!/apply|create/.test(log), log);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("new-token.ps1: a failing second apply says what to do, in both modes", { skip: process.platform !== "win32" }, () => {
  for (const args of [[], ["-KeepOnThisPc"]]) {
    const root = tmp();
    try {
      const k = fakeKubectl(root);
      const r = runPs(join(root, "office"), k.state, k.stubDir, { ...k.env, STUB_FAIL_APPLY_NS: "claude-code" }, args);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /claude-code/);
      assert.match(r.stderr, /agent-office already has the new token/);
      assert.match(r.stderr, /don't match/);
      assert.match(r.stderr, /run the script again/i);
      assert.match(r.stderr, /new token and sets both/);
      if (args.length === 0) assert.doesNotMatch(r.stderr, /token file/i, "no talk of a token file when there is none");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

function os_user() {
  return process.env.USERNAME || "";
}

// ======================================================================
// Fix round 2
// ======================================================================

test("clean: host with port, user@host:path, network paths", () => {
  for (const [input, forbidden, keep] of [
    ["Curl node1:6443/api/v1/secrets", /node1|6443|secrets|api/, "Curl"],
    ["Curl localhost:8080/admin/jane", /localhost|8080|admin|jane/, "Curl"],
    ["Curl 192.0.2.5:8080/api/users/jane", /192|8080|users|jane|api/, "Curl"],
    ["Clone git@github.com:jane/private-repo.git", /jane|private|github|git@/, "Clone"],
    ["List //nas/jane/secret/x.txt", /nas|jane|secret/, "x.txt"],
  ]) {
    const out = clean(input);
    assert.ok(!forbidden.test(out), `${input} -> ${out}`);
    assert.ok(out.includes(keep), `${input} -> ${out}`);
  }
});

test("clean: a Windows path inside a sentence does not eat the rest", () => {
  const a = clean("Copy C:\\a\\b.txt to docs/d.txt");
  assert.ok(a.includes("b.txt") && a.includes("d.txt") && a.includes("Copy") && a.includes(" to "), a);
  assert.ok(!a.includes("C:") && !/\ba\\/.test(a), a);
  const b = clean("Read C:\\a\\b.txt and fix the build/test step");
  assert.ok(b.includes("b.txt") && b.includes("and fix the build/test step"), b);
  assert.ok(!b.includes("C:"), b);
});

test("clean: a quoted path with an apostrophe in a folder name", () => {
  const out = clean("'C:\\Users\\O'Brien\\secret\\x.txt'");
  assert.ok(!/Users|Brien|secret/.test(out), out);
  assert.ok(out.includes("x.txt"), out);
});

test("clean: file names with a dot before a slash stay readable", () => {
  assert.equal(clean("Compare Node.js/Express with Deno"), "Compare Node.js/Express with Deno");
  assert.equal(clean("Diff README.md/CHANGELOG.md"), "Diff README.md/CHANGELOG.md");
});

test("speed: hostile texts with many slashes, colons, dots and quotes", () => {
  const shapes = [
    "/a".repeat(100000), "a:1/".repeat(50000), "a.".repeat(100000) + "/", ":/".repeat(100000),
    "'/a/".repeat(50000), '"C:\\a\\'.repeat(30000), "\\\\a\\".repeat(60000), "a@b.c:".repeat(30000),
    "1.2.3.4/".repeat(25000), "a b/".repeat(50000), "[::1]:80/".repeat(20000), "a:".repeat(100000),
  ];
  for (const big of shapes) {
    const t0 = Date.now();
    clean(big);
    clean(big.slice(0, 5000)); // also inside a limit that is below the cut
    const ms = Date.now() - t0;
    assert.ok(ms < 1500, `${big.slice(0, 12)}... took ${ms} ms`);
  }
});

// ---------- the laptop ----------

const lineFor = (tool, ti, more = {}) => { const i = pre(tool, ti, { tool_use_id: "toolu_1", ...more }); return toLine(i, ev(i)); };

test("mask: passwords and keys go, the rest of a command stays", () => {
  const S = "hunter2-Xy";
  const cases = [
    [`PGPASSWORD=${S} psql -h db`, "PGPASSWORD=[hidden] psql -h db"],
    [`export API_KEY="${S} with space" && make`, "export API_KEY=[hidden] && make"],
    [`tool --password ${S} --yes`, "tool --password [hidden] --yes"],
    [`tool --token='${S}' x`, "tool --token=[hidden] x"],
    [`curl -s -H "X-Api-Key: ${S}" http://sonarr/api`, "curl -s -H \"X-Api-Key: [hidden]\" http://sonarr/api"],
    [`curl -H 'Authorization: Bearer ${S}${S}' http://x`, "curl -H 'Authorization: Bearer [hidden]' http://x"],
    [`curl -u admin:${S} http://x/y`, "curl -u [hidden] http://x/y"],
    [`git clone https://me:${S}@github.com/a/b`, "git clone https://[hidden]@github.com/a/b"],
    [`sshpass -p ${S} ssh a@b ls`, "sshpass -p [hidden] ssh a@b ls"],
    [`mysql -uroot -p${S} -e 'show tables'`, "mysql -uroot -p[hidden] -e 'show tables'"],
    [`kubectl create secret generic a --from-literal=user=${S} -n b`, "kubectl create secret generic a --from-literal=user=[hidden] -n b"],
    [`echo '{"password": "${S}", "n": 1}'`, "echo '{\"password\": [hidden], \"n\": 1}'"],
    [`echo ghp_${"a1".repeat(18)}`, "echo [hidden]"],
    [`echo ${"aB3".repeat(12)}= | base64 -d`, "echo [hidden] | base64 -d"],
    [`cat <<X\n-----BEGIN PRIVATE KEY-----\n${S}\n-----END PRIVATE KEY-----\nX`, "cat <<X\n[hidden]\nX"],
    [`cat <<X\n-----BEGIN PRIVATE KEY-----\n${S}`, "cat <<X\n[hidden]"],
  ];
  for (const [from, to] of cases) assert.equal(mask(from), to);
});

test("mask: ordinary commands stay exactly as they are", () => {
  for (const c of [
    "kubectl get pods -A | grep -v Running",
    "kubectl get secrets -n media",
    "kubectl logs prowlarr-7c9f8b6d5-x2x9z -n media --tail=50",
    "cd /home/node/Homelab && git log --oneline -5\ngit status",
    "node --test 'images/agent-office/hook/*.test.mjs'",
    "for i in 1 2 3; do\n\techo $i\ndone",
  ]) assert.equal(mask(c), c);
});

test("mask: long texts are cut, a secret at the limit does not slip through, and it is quick", () => {
  const long = mask("x ".repeat(5000));
  assert.ok(long.length <= 1500 && long.endsWith("…"));
  assert.ok(!mask(`${"y ".repeat(745)}PASSWORD=${MARK}${"z".repeat(50)}`).includes("SECRET"));
  for (const c of ["a", "-", "token", "secret-", "a1", "\"", "curl -u", "-----BEGIN A-----"]) {
    const t = performance.now();
    mask(c.repeat(9000));
    assert.ok(performance.now() - t < 400, `${c}: ${performance.now() - t} ms`);
  }
  assert.equal(mask(undefined), "");
});

test("toLine: what each tool shows, and never file content, prompts or output", () => {
  const e = lineFor("Bash", { command: "kubectl get nodes", description: "List the nodes" }, { agent_id: "a", agent_type: "scout" });
  assert.deepEqual(e, { machine: "pc", role: "scout", chat: sha16("a"), id: sha16("toolu_1"), phase: "start", tool: "Bash", note: "List the nodes", line: "kubectl get nodes", at: NOW });
  const cases = [
    ["Read", { file_path: "/a/b.txt" }, "/a/b.txt"],
    ["Edit", { file_path: "/a/b.txt", old_string: MARK, new_string: MARK }, "/a/b.txt"],
    ["Write", { file_path: "/a/b.txt", content: MARK }, "/a/b.txt"],
    ["Grep", { pattern: "foo", path: "/src" }, "foo  in /src"],
    ["WebFetch", { url: `https://x.org/a?key=${MARK}`, prompt: MARK }, "https://x.org/a"],
    ["WebSearch", { query: "k3s backup" }, "k3s backup"],
    ["Agent", { subagent_type: "scout", description: "Find it", prompt: MARK }, "scout: Find it"],
    ["mcp__x__y", { anything: MARK }, ""],
  ];
  for (const [tool, ti, want] of cases) {
    const got = lineFor(tool, ti, { hook_event_name: "PostToolUse", tool_response: { stdout: MARK } });
    assert.deepEqual([got.line, got.phase], [want, "done"], tool);
    assert.ok(!JSON.stringify(got).includes(MARK), tool);
  }
  assert.equal(lineFor("Bash", { command: "x" }, { hook_event_name: "PostToolUseFailure" }).phase, "failed");
  assert.equal(toLine({ session_id: "s", hook_event_name: "Stop" }, ev({ session_id: "s", hook_event_name: "Stop" })), null);
});

test("the program sends the command to the homepage only with --screen-url, and never to the office", async () => {
  const seen = [];
  const server = http.createServer((q, a) => {
    let body = "";
    q.on("data", (c) => (body += c)).on("end", () => { seen.push([q.url, q.headers.authorization, body]); a.writeHead(204).end(); });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}`, dir = mkdtempSync(join(tmpdir(), "hook-")), token = join(dir, "t");
  writeFileSync(token, "tok");
  const run = (more) => new Promise((ok) => {
    const p = spawn(process.execPath, [SCRIPT, "--url", url, "--machine", "pc", "--token-file", token, ...more]);
    p.on("close", ok);
    p.stdin.end(JSON.stringify(pre("Bash", { command: "echo COMMAND-TEXT" })));
  });
  try {
    assert.equal(await run([]), 0);
    assert.deepEqual(seen.map((s) => s[0]), ["/api/events"]);
    assert.equal(await run(["--screen-url", url + "/"]), 0);
    assert.deepEqual(seen.slice(1).map((s) => s[0]).sort(), ["/api/events", "/api/screen"]);
    for (const [path, auth, body] of seen) {
      assert.equal(auth, "Bearer tok");
      assert.equal(body.includes("COMMAND-TEXT"), path === "/api/screen");
    }
  } finally {
    server.close();
    rmSync(dir, { recursive: true });
  }
});
