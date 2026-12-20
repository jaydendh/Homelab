// A made-up working day for the agent office, so that you can look at the page without Claude.
//
//   node tests/demo.mjs http://127.0.0.1:8000 <token>
//   OFFICE_URL=http://127.0.0.1:8000 OFFICE_TOKEN=<token> node tests/demo.mjs
//
// The office shows my homelab only, so the day is the homelab's: one session and its team (scout,
// builder, reviewer and tutor), all six states (typing, reading, working, thinking, waiting,
// resting), and a hand raised. Some texts have HTML in them, to check that the page shows them as
// plain text. DEMO_PC=1 also plays the PC as before: 2 machines, 3 sessions, 10 agents.
// Stop it with Ctrl+C: the sessions then say goodbye and leave. DEMO_SECONDS=60 stops it by itself.
//
// The token is never written in this file. Use a made-up one for a server you started yourself.
import { createHash } from 'node:crypto';

const [argUrl, argToken] = process.argv.slice(2);
const base = (argUrl || process.env.OFFICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const token = argToken || process.env.OFFICE_TOKEN || '';

if (!token) {                                   // also what happens when `node --test` runs every file in this folder
  console.log('Usage: node tests/demo.mjs <address> <token>   (or set OFFICE_URL and OFFICE_TOKEN)');
  process.exit(0);
}

/* ---------- sending ---------- */

let stopping = false;
let stopNow;
const stopped = new Promise((resolve) => { stopNow = resolve; });

// Waits that many seconds, or until somebody asks us to stop.
const sleep = (seconds) => Promise.race([new Promise((resolve) => setTimeout(resolve, seconds * 1000)), stopped]);

async function send(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status !== 204) throw new Error(`${method} ${path} answered ${response.status}`);
}

const hex = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);   // an id looks like this: 16 hex characters
let lastAt = 0;
const nextAt = () => (lastAt = Math.max(Date.now(), lastAt + 1));                     // every event is newer than the one before

// Sends one event. `who` is a session or a helper (see below).
async function say(who, event, more = {}) {
  if (stopping && event !== 'SessionEnd') return;
  const { machine, session, agent = '', role, project } = who;
  await send('POST', '/api/events', { machine, session, agent, role, project, event, at: nextAt(), ...more });
}

/* ---------- the cast ---------- */

const withPc = process.env.DEMO_PC === '1';
const sessionA = { machine: 'pc', session: hex('demo-a'), role: 'claude', project: 'opnsense-mcp' };
const sessionB = { machine: 'pc', session: hex('demo-b'), role: 'claude', project: 'my-game' };
const sessionC = { machine: 'homelab', session: hex('demo-c'), role: 'claude', project: 'Homelab' };
const TASKS = [
  ...(withPc ? [[sessionA, 'Build the homepage and the agent office'], [sessionB, 'Fix the <b>jump</b> button <img src=x onerror=alert(1)>']] : []),   // HTML in a text: it must show as text
  [sessionC, 'Check the cluster after the <b>reboot</b>'],
];

const TEAMS = {
  pc: [
    { name: 'scout', about: 'Looks things up in files, code and docs. Never changes anything.', color: 'blue', hat: 'cap' },
    { name: 'builder', about: 'Builds one task from an approved plan.', color: 'orange', hat: 'helmet' },
    { name: 'reviewer', about: 'Checks finished work against the plan. Never changes anything.', color: 'purple', hat: 'glasses' },
    { name: 'tutor', about: 'Explains what is being built and how.', color: 'green', hat: 'graduation' },
    { name: 'log-detective', about: 'Reads logs and explains what went wrong.', color: 'cyan', hat: 'beanie' },
    { name: 'backup-keeper', about: 'Checks that every backup ran and can be restored.', color: 'pink', hat: 'headphones' },
    { name: 'photo-sorter', about: 'Sorts holiday photos into albums by date.', color: 'yellow', hat: 'bow' },
    { name: 'recipe-writer', about: 'Writes down recipes and shopping lists.', color: 'purple', hat: 'crown' },
    { name: 'garden-planner', about: 'Plans what to plant and when to water.', color: 'yellow', hat: 'none' },
    { name: 'travel-agent', about: 'Finds trips and plans the days.', color: 'blue', hat: 'chef' },
  ],
  homelab: [
    { name: 'scout', about: 'Looks things up in files, code and docs. Never changes anything.', color: 'blue', hat: 'cap' },
    { name: 'builder', about: 'Builds one task from an approved plan.', color: 'orange', hat: 'helmet' },
    { name: 'reviewer', about: 'Checks finished work against the plan. Never changes anything.', color: 'purple', hat: 'glasses' },
    { name: 'tutor', about: 'Explains what is being built and how.', color: 'green', hat: 'graduation' },
  ],
};
if (!withPc) delete TEAMS.pc;

// A step is [tool, detail, seconds]. 'think' is a pause after a tool, so that the helper thinks.
const useTool = (who, tool, detail, seconds) => say(who, 'PreToolUse', { tool, detail }).then(() => sleep(seconds));
const think = (who, seconds) => say(who, 'PostToolUse', { tool: 'Bash' }).then(() => sleep(seconds));

// One helper, from the call that asks for it to going home: Agent call, SubagentStart, steps, SubagentStop.
async function helper(boss, role, task, steps) {
  const who = { ...boss, agent: hex(`${boss.session}:${role}`), role };
  await say(boss, 'PreToolUse', { tool: 'Agent', helper: role, detail: task });
  await sleep(1.5);
  await say(who, 'SubagentStart');
  for (const [tool, detail, seconds] of steps) {
    if (tool === 'think') await think(who, seconds);
    else await useTool(who, tool, detail, seconds);
  }
  await say(who, 'SubagentStop');
}

const after = async (seconds, job) => { await sleep(seconds); return job(); };

/* ---------- the day ---------- */

async function mainSessionA() {
  await say(sessionA, 'UserPromptSubmit');
  await sleep(2);
  const own = (async () => {                       // the session's own work while the helpers work
    await useTool(sessionA, 'Read', 'plan.md', 5);
    await think(sessionA, 7);
    await useTool(sessionA, 'Edit', 'services.yaml', 6);
    await useTool(sessionA, 'Bash', 'Run the tests', 6);
  })();
  await Promise.all([
    own,
    helper(sessionA, 'scout', 'Find the node names', [['Read', 'README.md', 5], ['Grep', '', 4], ['Read', 'values.yaml', 5]]),
    after(4, () => helper(sessionA, 'builder', 'Build the homepage app', [['Edit', 'configmap.yaml', 6], ['Bash', 'Check the manifests', 7], ['Read', 'services.yaml', 5], ['think', '', 8], ['Edit', 'deployment.yaml', 6]])),
    after(9, () => helper(sessionA, 'reviewer', 'Review the Grafana change', [['Read', 'values.yaml', 5], ['think', '', 8], ['Bash', 'Compare before and after', 6], ['Read', 'ingress.yaml', 5]])),
    after(14, () => helper(sessionA, 'log-detective', 'Find out why the nginx pod restarts', [['Bash', 'Read the last log lines', 6], ['Grep', '', 5], ['Bash', 'Check the pod events', 6]])),
  ]);
  await say(sessionA, 'Stop');                     // rests at the coffee corner
  await sleep(10);
}

async function mainSessionB() {
  await say(sessionB, 'UserPromptSubmit');
  await Promise.all([
    (async () => {
      await useTool(sessionB, 'Edit', 'jump.gd', 6);
      await useTool(sessionB, 'Bash', '<img src=x onerror=alert(1)>', 5);   // HTML in a step text too
      await say(sessionB, 'PermissionRequest', { tool: 'Bash' });            // a raised hand
      await sleep(14);
      await think(sessionB, 7);
      await useTool(sessionB, 'Read', 'player.gd', 5);
      await say(sessionB, 'Stop');
      await sleep(6);
    })(),
    after(8, () => helper(sessionB, 'tutor', 'Explain what a signal is', [['Read', 'signals.md', 5], ['think', '', 7], ['Edit', 'notes.md', 6]])),
  ]);
}

async function mainSessionC() {
  await say(sessionC, 'UserPromptSubmit');
  await Promise.all([
    (async () => {
      await useTool(sessionC, 'Bash', 'Check the nodes', 7);
      await useTool(sessionC, 'Read', 'values.yaml', 5);
      await useTool(sessionC, 'Bash', '<img src=x onerror=alert(1)>', 5);       // HTML in a step text too
      await say(sessionC, 'PermissionRequest', { tool: 'Bash' });               // a raised hand
      await sleep(12);
      await think(sessionC, 7);
      await useTool(sessionC, 'Edit', 'configmap.yaml', 6);
      await say(sessionC, 'Stop');                                              // rests at the coffee corner
      await sleep(12);
    })(),
    after(3, () => helper(sessionC, 'scout', 'List the pods that are not Ready', [['Bash', 'List the pods', 6], ['Grep', '', 4], ['Read', 'events.log', 5]])),
    after(7, () => helper(sessionC, 'builder', 'Change the <b>replica</b> count', [['Edit', 'deployment.yaml', 6], ['Bash', 'Check the manifests', 7], ['think', '', 8], ['Edit', 'kustomization.yaml', 6]])),
    after(12, () => helper(sessionC, 'reviewer', 'Review the change', [['Read', 'deployment.yaml', 5], ['think', '', 8], ['Bash', 'Compare before and after', 6]])),
    after(17, () => helper(sessionC, 'tutor', 'Explain what a replica is', [['Read', 'notes.md', 5], ['think', '', 7], ['Edit', 'notes.md', 6]])),
  ]);
}

async function day() {
  await Promise.all(Object.entries(TEAMS).map(([machine, agents]) => send('PUT', '/api/team', { machine, agents })));
  for (const [who, task] of TASKS) await say(who, 'SessionStart', { task });
  await Promise.all([...(withPc ? [mainSessionA(), mainSessionB()] : []), mainSessionC()]);
}

/* ---------- start and stop ---------- */

async function goodbye() {
  stopping = true;
  stopNow();
}

process.on('SIGINT', goodbye);
process.on('SIGTERM', goodbye);
if (process.env.DEMO_SECONDS) setTimeout(goodbye, Number(process.env.DEMO_SECONDS) * 1000);

console.log(`Playing a made-up day at ${base}. Ctrl+C stops it.`);
try {
  while (!stopping) await day();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
for (const [who] of TASKS) await say(who, 'SessionEnd').catch(() => {});     // everybody goes home
console.log('Done.');
