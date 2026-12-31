// Checks the morning pick's copies of the agent office hook and its settings.
// Run: node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
//
//   pick/office/office-hook.mjs  == images/agent-office/hook/office-hook.mjs
//   pick/office/70-office.json   == settings-example.json, minus Interrupt, with the pick's paths and --machine roadmap,
//                                   and with --agents-dir added
//   pick/office/roadmap-bot.md   describes roadmap-bot the same way office.mjs does (so the pick's team list keeps him)
//
// To renew the hook's copy after a change to office-hook.mjs:
//   node kubernetes/apps/roadmap-sync/tests/office-copies.test.mjs --renew
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAgent } from "../../../../images/agent-office/hook/office-hook.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..", "..");
const ORIGINAL = join(ROOT, "images", "agent-office", "hook", "office-hook.mjs");
const EXAMPLE = join(ROOT, "images", "agent-office", "hook", "settings-example.json");
const COPY = join(HERE, "..", "pick", "office", "office-hook.mjs");
const SETTINGS = join(HERE, "..", "pick", "office", "70-office.json");
const BOT = join(HERE, "..", "pick", "office", "roadmap-bot.md");
const CRON = join(HERE, "..", "cronjob.yaml");
const lf = (s) => s.replace(/\r\n/g, "\n");

test("the pick's hook is the same text as office-hook.mjs", () => {
  assert.ok(lf(readFileSync(COPY, "utf8")) === lf(readFileSync(ORIGINAL, "utf8")), "pick/office/office-hook.mjs differs from office-hook.mjs. Renew it with:\n  node kubernetes/apps/roadmap-sync/tests/office-copies.test.mjs --renew");
});

test("the pick's settings are the example without Interrupt, with the pick's own values, and nothing else", () => {
  const actual = JSON.parse(readFileSync(SETTINGS, "utf8"));
  const expected = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  const values = {
    "--url": "http://agent-office.agent-office.svc.cluster.local",
    "--machine": "roadmap",
    "--token-file": "/etc/agent-office/token/OFFICE_TOKEN",
  };
  delete expected.hooks.Interrupt; // Claude Code 2.1.332 does not know it
  for (const entries of Object.values(expected.hooks)) {
    for (const entry of entries) {
      for (const hook of entry.hooks) {
        hook.args = hook.args.map((arg, i, all) => (i === 0 ? "/etc/agent-office/hook/office-hook.mjs" : all[i - 1] in values ? values[all[i - 1]] : arg));
        const screen = hook.args.indexOf("--screen-url"); // the pick shows no commands on the homepage
        if (screen > 0) hook.args.splice(screen, 2);
        hook.args.push("--agents-dir", "/etc/agent-office/agents");
      }
    }
  }
  assert.deepEqual(actual, expected, "pick/office/70-office.json differs from settings-example.json (minus Interrupt and --screen-url, with the pick's values and --agents-dir)");
});

test("the pick's team list holds roadmap-bot with the fields office.mjs sends, and nothing else", () => {
  const agent = readAgent(readFileSync(BOT, "utf8"));
  assert.deepEqual(agent, { name: "roadmap-bot", about: "Copies my roadmap from GitHub into Anytype every 5 minutes", color: "orange", hat: "helmet" });
});

test("the CronJob mounts the hook, the settings, the team folder and the optional token, all read-only", () => {
  const cron = readFileSync(CRON, "utf8");
  for (const p of ["/etc/agent-office/hook", "/etc/claude-code/managed-settings.d", "/etc/agent-office/agents", "/etc/agent-office/token"]) {
    assert.match(cron, new RegExp(`mountPath: ${p.replaceAll("/", "\\/")}\\n\\s+readOnly: true`), `${p} is mounted read-only`);
  }
  assert.match(cron, /secretName: agent-office-token\n\s+optional: true/);
});

test("the pick may reach the office on its container port 8000 and nothing more", () => {
  const policy = readFileSync(join(HERE, "..", "networkpolicy-pick.yaml"), "utf8");
  const at = policy.indexOf("kubernetes.io/metadata.name: agent-office");
  assert.ok(at > 0, "a rule names the agent-office namespace");
  const from = policy.lastIndexOf("    - to:", at);
  const next = policy.indexOf("    - to:", at);
  const rule = policy.slice(from, next > 0 ? next : undefined);
  assert.match(rule, /app: agent-office/);
  assert.deepEqual([...rule.matchAll(/port: (\d+)/g)].map((m) => m[1]), ["8000"]);
  assert.ok(!/ipBlock/.test(rule));
  const ports = [...policy.matchAll(/port: (\d+)/g)].map((m) => m[1]);
  assert.deepEqual(ports, ["53", "53", "31012", "3001", "8000"], "no other port was opened");
});

test("the sync pod gets the office token read-only and optional, and its URL and file by env", () => {
  const sts = readFileSync(join(HERE, "..", "statefulset.yaml"), "utf8");
  assert.match(sts, /name: OFFICE_URL\n\s+value: http:\/\/agent-office\.agent-office\.svc\.cluster\.local\n/);
  assert.match(sts, /name: OFFICE_TOKEN_FILE\n\s+value: \/office\/OFFICE_TOKEN\n/);
  assert.match(sts, /mountPath: \/office\n\s+readOnly: true/);
  assert.match(sts, /secretName: agent-office-token\n\s+optional: true\n\s+defaultMode: 0440/);
});

// `node office-copies.test.mjs --renew` rewrites the copy.
if (process.argv.includes("--renew")) {
  copyFileSync(ORIGINAL, COPY);
  console.log("renewed " + COPY);
}

test("kustomization.yaml puts app/office.mjs in the sync's ConfigMap and builds the pick's office ConfigMap", () => {
  const k = readFileSync(join(HERE, "..", "kustomization.yaml"), "utf8");
  for (const f of ["app/office.mjs", "pick/office/office-hook.mjs", "pick/office/70-office.json", "pick/office/roadmap-bot.md"]) {
    assert.ok(k.includes(`- ${f}`), `${f} is listed in kustomization.yaml`);
  }
});
