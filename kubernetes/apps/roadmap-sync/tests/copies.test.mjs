// Checks that the copies in the homelab pod's ConfigMaps match their originals.
// Run: node --test 'kubernetes/apps/roadmap-sync/tests/*.test.mjs'
//
//   coach/SKILL.md      == SKILL.md in kubernetes/apps/claude-code/configmap-roadmap-coach.yaml
//   pick/mcp.json       == the anytype server in .mcp.json at the repository's root
//                          (same server; the pod needs no `env -u` wrapper)
//   configmap-settings.yaml in kubernetes/apps/claude-code approves "anytype" with
//                          enabledMcpjsonServers (and never enableAllProjectMcpServers)
//
// To renew the skill's copy after a change to coach/SKILL.md:
//   node kubernetes/apps/roadmap-sync/tests/copies.test.mjs --renew
// No packages: a ConfigMap's text is read by its indentation, not by a YAML reader.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..", "..");
const SKILL = join(HERE, "..", "coach", "SKILL.md");
const PICK_MCP = join(HERE, "..", "pick", "mcp.json");
const SKILL_MAP = join(ROOT, "kubernetes", "apps", "claude-code", "configmap-roadmap-coach.yaml");
const PROJECT_MCP = join(ROOT, ".mcp.json");
const SETTINGS_MAP = join(ROOT, "kubernetes", "apps", "claude-code", "configmap-settings.yaml");
const RENEW = "node kubernetes/apps/roadmap-sync/tests/copies.test.mjs --renew";

const lf = (s) => s.replace(/\r\n/g, "\n");

// Finds `  <key>: |` (a block scalar under `data:`) and returns its lines with the
// indentation removed, plus where the block starts and ends in the file's lines.
function findBlock(yaml, key) {
  const lines = lf(yaml).split("\n");
  const start = lines.findIndex((l) => new RegExp(`^( +)${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: \\|[+-]?\\s*$`).test(l));
  if (start < 0) return null;
  const keyIndent = lines[start].match(/^ */)[0].length;
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === "" || lines[end].match(/^ */)[0].length > keyIndent)) end++;
  while (end > start + 1 && lines[end - 1].trim() === "") end--; // blank lines after the block are not part of it
  const body = lines.slice(start + 1, end);
  const first = body.find((l) => l.trim() !== "");
  if (first === undefined) return null;
  const indent = first.match(/^ */)[0].length;
  return { start, end, indent, lines, body: body.map((l) => (l.trim() === "" ? "" : l.slice(indent))) };
}

// A block scalar with the plain `|` keeps one final line break.
function blockText(yaml, key) {
  const b = findBlock(yaml, key);
  if (!b) return null;
  const text = b.body.join("\n").replace(/\n*$/, "");
  return text === "" ? null : text + "\n";
}

test("SKILL.md in configmap-roadmap-coach.yaml is the same text as coach/SKILL.md", () => {
  const original = lf(readFileSync(SKILL, "utf8"));
  const copy = blockText(readFileSync(SKILL_MAP, "utf8"), "SKILL.md");
  assert.notEqual(copy, null, "found no block 'SKILL.md: |' in configmap-roadmap-coach.yaml");
  assert.ok(copy.length > 1000, "the block 'SKILL.md' in configmap-roadmap-coach.yaml is almost empty");
  assert.ok(original === copy, `the copy in configmap-roadmap-coach.yaml differs from coach/SKILL.md. Renew it with:\n  ${RENEW}`);
});

test(".mcp.json is the picking job's server, without the env -u wrapper, and nothing else", () => {
  const actual = JSON.parse(readFileSync(PROJECT_MCP, "utf8"));
  const expected = JSON.parse(readFileSync(PICK_MCP, "utf8"));
  // The pod has no CLAUDE_CODE_OAUTH_TOKEN or KUMA_PUSH_URL, so no wrapper is needed.
  const args = expected.mcpServers.anytype.args;
  assert.equal(args[0], "-u", "pick/mcp.json no longer starts with the env -u wrapper; update this test");
  expected.mcpServers.anytype.command = "npx";
  expected.mcpServers.anytype.args = args.slice(args.indexOf("npx") + 1);
  // npm_config_ignore_scripts comes from pick/mcp.json itself (no install scripts in either place).
  assert.deepEqual(actual, expected, ".mcp.json differs from pick/mcp.json (minus the env -u wrapper)");
});

test("the pod's managed settings approve the server anytype by name, and not every project server", () => {
  const yaml = readFileSync(SETTINGS_MAP, "utf8");
  const text = blockText(yaml, "80-roadmap-mcp.json");
  assert.notEqual(text, null, "found no block '80-roadmap-mcp.json: |' in configmap-settings.yaml");
  assert.deepEqual(JSON.parse(text), { enabledMcpjsonServers: ["anytype"] });
  assert.ok(!yaml.includes("enableAllProjectMcpServers: true") && !/"enableAllProjectMcpServers"\s*:\s*true/.test(yaml), "enableAllProjectMcpServers must not be turned on");
});

// `node copies.test.mjs --renew` rewrites the skill's block in the ConfigMap.
if (process.argv.includes("--renew")) {
  const yaml = lf(readFileSync(SKILL_MAP, "utf8"));
  const b = findBlock(yaml, "SKILL.md");
  if (!b) {
    console.error("found no block 'SKILL.md: |' in configmap-roadmap-coach.yaml");
    process.exit(1);
  }
  const pad = " ".repeat(b.indent);
  const text = lf(readFileSync(SKILL, "utf8")).replace(/\n$/, "").split("\n");
  const block = text.map((l) => (l === "" ? "" : pad + l));
  const out = [...b.lines.slice(0, b.start + 1), ...block, ...b.lines.slice(b.end)];
  writeFileSync(SKILL_MAP, out.join("\n"));
  console.log("renewed " + SKILL_MAP);
}
