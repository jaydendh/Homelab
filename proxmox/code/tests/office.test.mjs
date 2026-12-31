// Tests for office.js, the OpenCode plugin that reports to the agent office. Run: node --test "proxmox/code/tests/*.test.mjs"
// A fake office checks every body as strictly as the real one (see fake-office.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OfficePlugin } from "../files/office.js";
import { startOffice } from "./fake-office.mjs";

const until = async (cond, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A plugin that talks to a fake office, with its own home folder and token file. */
async function setup({ mode = "ok", token = "secret-token", tokenOnDisk = token, directory } = {}) {
  const office = await startOffice({ token, mode });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "office-test-"));
  const tokenFile = path.join(home, "OFFICE_TOKEN");
  if (tokenOnDisk !== null) fs.writeFileSync(tokenFile, tokenOnDisk + "\n");
  const keep = { ...process.env };
  Object.assign(process.env, { OFFICE_URL: office.url, OFFICE_TOKEN_FILE: tokenFile, HOME: home });
  delete process.env.XDG_CONFIG_HOME;
  const project = directory ?? path.join(home, "work", "my-project");
  fs.mkdirSync(project, { recursive: true });
  const hooks = await OfficePlugin({ directory: project, client: {}, project: {} });
  const done = async () => {
    await office.close();
    for (const k of ["OFFICE_URL", "OFFICE_TOKEN_FILE", "HOME"]) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { office, hooks, home, project, tokenFile, done, events: office.got.events };
}
const idle = (hooks, id) => hooks.event({ event: { type: "session.idle", properties: { sessionID: id } } });
const created = (hooks, id, parentID) => hooks.event({ event: { type: "session.created", properties: { sessionID: id, info: { id, ...(parentID ? { parentID } : {}) } } } });
const say = (hooks, id, agent) => hooks["chat.message"]({ sessionID: id, agent }, { message: { id: "m", role: "user", sessionID: id, agent }, parts: [{ type: "text", text: "PROMPTMARK" }] });
const before = (hooks, id, tool, args, callID = "c1") => hooks["tool.execute.before"]({ tool, sessionID: id, callID }, { args });
const after = (hooks, id, tool, args, callID = "c1") => hooks["tool.execute.after"]({ tool, sessionID: id, callID, args }, { title: "t", output: "OUTPUTMARK" });
const names = (events) => events.map((e) => e.event + (e.tool ? ":" + e.tool : ""));

test("the team is sent at start: builder and reviewer with a colour and a hat", async () => {
  const t = await setup();
  await until(() => t.office.got.teams.length >= 1);
  const team = t.office.got.teams[0];
  assert.equal(team.machine, "code");
  assert.deepEqual(team.agents.map((a) => a.name), ["builder", "reviewer"]);
  for (const a of team.agents) { assert.ok(a.color); assert.ok(a.hat); assert.ok(a.about); }
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("agents the owner or the AI added are in the team: name and first sentence only, at most 40", async () => {
  const t = await setup();
  const dir = path.join(t.home, ".config", "opencode", "agents");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "docs.md"), "---\ndescription: Writes the docs. SECONDSENTENCEMARK is not shown.\nmode: subagent\n---\nINSTRUCTIONSMARK do this and that\n");
  fs.writeFileSync(path.join(dir, "linker.md"), "---\ndescription: >\n  Reads /home/someone/FOLDERMARK/x and https://example.test/URLMARK now. Second.\n---\nbody\n");
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(dir, `z${String(i).padStart(2, "0")}.md`), `---\ndescription: Agent number ${i}.\n---\nx\n`);
  fs.mkdirSync(path.join(t.project, ".opencode", "agents"), { recursive: true });
  fs.writeFileSync(path.join(t.project, ".opencode", "agents", "local.md"), "---\ndescription: A project agent.\n---\nx\n");
  await say(t.hooks, "ses_1", "builder"); // asks for a new team at the first request
  await until(() => t.office.got.teams.length >= 2);
  const team = t.office.got.teams.at(-1);
  assert.equal(team.agents.length, 40);
  assert.equal(team.agents[0].name, "builder");
  const docs = team.agents.find((a) => a.name === "docs");
  assert.equal(docs.about, "Writes the docs.");
  const linker = team.agents.find((a) => a.name === "linker");
  assert.ok(linker);
  const sent = JSON.stringify(t.office.got.teams);
  for (const mark of ["SECONDSENTENCEMARK", "INSTRUCTIONSMARK", "FOLDERMARK", "URLMARK"]) assert.ok(!sent.includes(mark), mark);
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("a request, a tool, and the end: the events, in order, with names the office knows", async () => {
  const t = await setup();
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await before(t.hooks, "ses_1", "read", { filePath: "/x/y/notes.md" });
  await after(t.hooks, "ses_1", "read", {});
  await before(t.hooks, "ses_1", "write", { filePath: "/x/y/tool.mjs", content: "CONTENTMARK" }, "c2");
  await after(t.hooks, "ses_1", "write", {}, "c2");
  await before(t.hooks, "ses_1", "grep", { pattern: "PATTERNMARK" }, "c3");
  await before(t.hooks, "ses_1", "bash", { command: "echo COMMANDMARK", description: "DESCMARK" }, "c4");
  await before(t.hooks, "ses_1", "webfetch", { url: "https://example.test/URLMARK" }, "c5");
  await idle(t.hooks, "ses_1");
  await until(() => t.events.length >= 10);
  assert.deepEqual(names(t.events), [
    "SubagentStart", "UserPromptSubmit", "PreToolUse:Read", "PostToolUse", "PreToolUse:Write", "PostToolUse",
    "PreToolUse:Grep", "PreToolUse:Bash", "PreToolUse:WebFetch", "SessionEnd",
  ]);
  const [read, write] = [t.events[2], t.events[4]];
  assert.equal(read.detail, "notes.md");
  assert.equal(write.detail, "tool.mjs");
  assert.equal(t.events[7].detail, "");
  assert.equal(t.events[0].role, "builder");
  assert.equal(t.events[0].project, "my-project");
  assert.equal(t.events[0].machine, "code");
  // the same session for all, one person for the builder, none for the end of the session
  assert.equal(new Set(t.events.map((e) => e.session)).size, 1);
  assert.equal(new Set(t.events.slice(0, 9).map((e) => e.agent)).size, 1);
  assert.match(t.events[0].agent, /^[0-9a-f]{16}$/);
  assert.equal(t.events.at(-1).agent, "");
  const at = t.events.map((e) => e.at);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.equal(new Set(at).size, at.length);
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("a reviewer started by builder's task tool is a second person; the session ends when nobody is left", async () => {
  const t = await setup();
  await created(t.hooks, "ses_root");
  await say(t.hooks, "ses_root", "builder");
  await before(t.hooks, "ses_root", "task", { description: "DESCMARK", prompt: "PROMPTMARK", subagent_type: "reviewer" });
  await created(t.hooks, "ses_child", "ses_root");
  await say(t.hooks, "ses_child", "reviewer");
  await before(t.hooks, "ses_child", "read", { filePath: "/a/b/code.mjs" });
  await idle(t.hooks, "ses_child");
  await after(t.hooks, "ses_root", "task", {});
  await idle(t.hooks, "ses_root");
  await until(() => t.events.length >= 9);
  assert.deepEqual(names(t.events), [
    "SubagentStart", "UserPromptSubmit", "PreToolUse:Agent", "SubagentStart", "UserPromptSubmit",
    "PreToolUse:Read", "SubagentStop", "PostToolUse", "SessionEnd",
  ]);
  const [builder, , call, reviewer] = t.events;
  assert.equal(call.helper, "reviewer");
  assert.equal(call.detail, "");
  assert.equal(reviewer.role, "reviewer");
  assert.equal(reviewer.session, builder.session); // the child belongs to the same session
  assert.notEqual(reviewer.agent, builder.agent);
  assert.equal(t.events[6].agent, reviewer.agent);
    assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("a question and the answer, and a tool that failed", async () => {
  const t = await setup();
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await before(t.hooks, "ses_1", "bash", { command: "rm COMMANDMARK" });
  await t.hooks.event({ event: { type: "permission.asked", properties: { id: "per_1", sessionID: "ses_1", permission: "bash", patterns: ["rm COMMANDMARK"], metadata: { command: "rm COMMANDMARK" }, always: ["rm *"], tool: { messageID: "m", callID: "c1" } } } });
  await t.hooks.event({ event: { type: "permission.replied", properties: { sessionID: "ses_1", requestID: "per_1", reply: "reject" } } });
  await t.hooks.event({ event: { type: "message.part.updated", properties: { sessionID: "ses_1", part: { type: "tool", tool: "bash", callID: "c1", state: { status: "error", error: "ERRORMARK" } } } } });
  await t.hooks.event({ event: { type: "message.part.updated", properties: { sessionID: "ses_1", part: { type: "tool", tool: "bash", callID: "c1", state: { status: "error", error: "ERRORMARK" } } } } });
  await idle(t.hooks, "ses_1");
  await until(() => t.events.length >= 7);
  assert.deepEqual(names(t.events), [
    "SubagentStart", "UserPromptSubmit", "PreToolUse:Bash", "PermissionRequest", "PostToolUse", "PostToolUseFailure:Bash", "SessionEnd",
  ]);
  assert.equal(t.events[3].detail, "Wants to run a command");
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("a second request in the same session starts again, newer than the goodbye", async () => {
  const t = await setup();
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await idle(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await idle(t.hooks, "ses_1");
  await until(() => t.events.length >= 6);
  assert.deepEqual(names(t.events), ["SubagentStart", "UserPromptSubmit", "SessionEnd", "SubagentStart", "UserPromptSubmit", "SessionEnd"]);
  const at = t.events.map((e) => e.at);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] > at[i - 1]);
  await t.done();
});

test("nothing that was typed, run, written, fetched or described is sent", async () => {
  const dir = path.join(os.tmpdir(), "FOLDERMARK1", "FOLDERMARK2");
  const t = await setup({ directory: path.join(dir, "proj-" + process.pid) });
  const agents = path.join(t.home, ".config", "opencode", "agents");
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, "helper.md"), "---\ndescription: Helps. AGENTDESCMARK follows here.\n---\nAGENTBODYMARK\n");
  await created(t.hooks, "ses_root");
  await say(t.hooks, "ses_root", "builder");
  await before(t.hooks, "ses_root", "read", { filePath: "/FOLDERMARK3/FOLDERMARK4/ok.txt" });
  await before(t.hooks, "ses_root", "read", { filePath: "C:\\FOLDERMARK5\\FOLDERMARK6\\win.txt" }, "c2");
  await before(t.hooks, "ses_root", "write", { filePath: "/FOLDERMARK7/out.txt", content: "CONTENTMARK" }, "c3");
  await before(t.hooks, "ses_root", "edit", { filePath: "/FOLDERMARK8/e.txt", oldString: "OLDMARK", newString: "NEWMARK" }, "c4");
  await before(t.hooks, "ses_root", "bash", { command: "curl https://URLMARK.example/COMMANDMARK", description: "DESCMARK" }, "c5");
  await before(t.hooks, "ses_root", "webfetch", { url: "https://URLMARK.example/page" }, "c6");
  await before(t.hooks, "ses_root", "grep", { pattern: "PATTERNMARK", path: "/FOLDERMARK9" }, "c7");
  await before(t.hooks, "ses_root", "skill", { name: "SKILLMARK" }, "c8");
  await before(t.hooks, "ses_root", "task", { description: "TASKDESCMARK", prompt: "TASKPROMPTMARK", subagent_type: "reviewer" }, "c9");
  await created(t.hooks, "ses_child", "ses_root");
  await say(t.hooks, "ses_child", "reviewer");
  await t.hooks.event({ event: { type: "permission.asked", properties: { id: "p", sessionID: "ses_child", permission: "bash", patterns: ["PATTERNMARK"], metadata: { command: "COMMANDMARK" }, always: ["COMMANDMARK *"] } } });
  await t.hooks.event({ event: { type: "message.part.updated", properties: { sessionID: "ses_child", part: { type: "tool", tool: "bash", callID: "x", state: { status: "error", error: "ERRORMARK", input: { command: "COMMANDMARK" } } } } } });
  await t.hooks.event({ event: { type: "session.updated", properties: { sessionID: "ses_root", info: { id: "ses_root", title: "TITLEMARK" } } } });
  await idle(t.hooks, "ses_child");
  await idle(t.hooks, "ses_root");
  await until(() => t.events.length >= 16);
  const everything = t.office.got.raw.join("\n");
  assert.ok(everything.length > 500);
  for (const mark of ["PROMPTMARK", "COMMANDMARK", "CONTENTMARK", "OLDMARK", "NEWMARK", "DESCMARK", "URLMARK", "PATTERNMARK", "SKILLMARK",
    "TASKDESCMARK", "TASKPROMPTMARK", "ERRORMARK", "TITLEMARK", "OUTPUTMARK", "AGENTDESCMARK", "AGENTBODYMARK",
    ...Array.from({ length: 9 }, (_, i) => "FOLDERMARK" + (i + 1))]) {
    assert.ok(!everything.includes(mark), "leaked: " + mark);
  }
  assert.ok(!everything.includes(t.home), "a full path was sent");
  assert.ok(!everything.includes("secret-token"), "the token is in a body");
  assert.deepEqual(t.events.filter((e) => e.event === "PreToolUse" && e.tool === "Read").map((e) => e.detail), ["ok.txt", "win.txt"]);
  assert.match(t.events[0].project, /^proj-/);
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("without a token nothing is sent and nothing breaks", async () => {
  const t = await setup({ tokenOnDisk: null });
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await before(t.hooks, "ses_1", "read", { filePath: "a.txt" });
  await idle(t.hooks, "ses_1");
  await wait(200);
  assert.equal(t.office.got.requests, 0);
  // the token appears later: it is read again at each send
  fs.writeFileSync(t.tokenFile, "secret-token\n");
  await say(t.hooks, "ses_1", "builder");
  await until(() => t.events.length >= 1);
  await t.done();
});

test("with OFFICE_VIA_GATE=1 no token file is needed and none is sent", async () => {
  process.env.OFFICE_VIA_GATE = "1";
  const t = await setup({ token: null, tokenOnDisk: null });
  try {
    await created(t.hooks, "ses_1");
    await say(t.hooks, "ses_1", "builder");
    await idle(t.hooks, "ses_1");
    await until(() => t.events.length >= 3);
    assert.deepEqual(t.office.got.bad, []);
  } finally {
    delete process.env.OFFICE_VIA_GATE;
    await t.done();
  }
});

test("a wrong token gets nothing in, and nothing breaks", async () => {
  const t = await setup({ tokenOnDisk: "wrong" });
  await say(t.hooks, "ses_1", "builder");
  await idle(t.hooks, "ses_1");
  await wait(200);
  assert.equal(t.events.length, 0);
  await t.done();
});

test("without OFFICE_URL nothing is sent", async () => {
  const t = await setup();
  const keep = process.env.OFFICE_URL;
  delete process.env.OFFICE_URL;
  const hooks = await OfficePlugin({ directory: t.project });
  await say(hooks, "ses_9", "builder");
  await idle(hooks, "ses_9");
  await wait(200);
  assert.equal(t.office.got.requests, 1); // only the first plugin's team
  process.env.OFFICE_URL = keep;
  await t.done();
});

test("an office that is down costs OpenCode nothing", async () => {
  const t = await setup({ mode: "down" });
  const started = Date.now();
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  for (let i = 0; i < 20; i++) await before(t.hooks, "ses_1", "read", { filePath: "a.txt" }, "c" + i);
  await idle(t.hooks, "ses_1");
  assert.ok(Date.now() - started < 1500, "took " + (Date.now() - started));
  await t.done();
});

test("an office that never answers: the hooks are quick, the end waits 2 seconds at most, later calls are not held up", async () => {
  const t = await setup({ mode: "hang" });
  await created(t.hooks, "ses_1");
  let started = Date.now();
  await say(t.hooks, "ses_1", "builder");
  for (let i = 0; i < 20; i++) await before(t.hooks, "ses_1", "read", { filePath: "a.txt" }, "c" + i);
  assert.ok(Date.now() - started < 200, "the tool path took " + (Date.now() - started));
  started = Date.now();
  await idle(t.hooks, "ses_1");
  const first = Date.now() - started;
  assert.ok(first < 2600, "the end took " + first);
  started = Date.now();
  await say(t.hooks, "ses_1", "builder");
  await idle(t.hooks, "ses_1");
  assert.ok(Date.now() - started < 2600, "the second end took " + (Date.now() - started));
  await t.done();
});

test("an office that answers with an error is no problem either", async () => {
  const t = await setup({ mode: "error" });
  await say(t.hooks, "ses_1", "builder");
  await idle(t.hooks, "ses_1");
  assert.ok(true);
  await t.done();
});

test("odd input never throws", async () => {
  const t = await setup();
  const junk = [undefined, null, 5, "x", [], {}, { sessionID: 3 }, { event: null }];
  for (const j of junk) {
    await t.hooks["chat.message"](j, j);
    await t.hooks["tool.execute.before"](j, j);
    await t.hooks["tool.execute.after"](j, j);
    await t.hooks.event(j);
    await t.hooks.event({ event: { type: "permission.asked", properties: j } });
    await t.hooks.event({ event: { type: "session.idle", properties: j } });
    await t.hooks.event({ event: { type: "message.part.updated", properties: j } });
  }
  assert.deepEqual(t.office.got.bad, []);
  await t.done();
});

test("a person who changes agent in the same session: the old one leaves, the new one comes", async () => {
  const t = await setup();
  await created(t.hooks, "ses_1");
  await say(t.hooks, "ses_1", "builder");
  await say(t.hooks, "ses_1", "plan");
  await idle(t.hooks, "ses_1");
  await until(() => t.events.length >= 6);
  assert.deepEqual(names(t.events), ["SubagentStart", "UserPromptSubmit", "SubagentStart", "SubagentStop", "UserPromptSubmit", "SessionEnd"]);
  assert.deepEqual(t.events.filter((e) => e.event === "SubagentStart").map((e) => e.role), ["builder", "plan"]);
  await t.done();
});

test("the plugin file has one export only (OpenCode runs every export as a plugin) and no imports beyond node:", async () => {
  const mod = await import("../files/office.js");
  assert.deepEqual(Object.keys(mod), ["OfficePlugin"]);
  const source = fs.readFileSync(new URL("../files/office.js", import.meta.url), "utf8");
  for (const m of source.matchAll(/^import .* from "(.*)";/gm)) assert.match(m[1], /^node:/);
});
