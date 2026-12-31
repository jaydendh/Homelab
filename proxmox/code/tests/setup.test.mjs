// Tests for setup.sh with fake pct, pvesm, pveam, pvesh and id commands in PATH. No Proxmox, no container.
// The fakes log every call's arguments, so the tests can show that no secret is ever in an argument.
// What these tests can NOT show: that the commands inside the container work. That needs a real run.
// Run: node --test "proxmox/code/tests/*.test.mjs"
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const SETUP = new URL("../setup.sh", import.meta.url).pathname;
const PASSWORD = "Correct-Horse-9!Staple";
const KEY = "owui-SECRETKEY-1234567890";
const TOKEN = "office-SECRETTOKEN-0987654321";

// One script that plays pct, pvesm, pveam, pvesh and id (by its name). See fake-pve.sh.
const FAKE = fs.readFileSync(new URL("./fake-pve.sh", import.meta.url), "utf8");

function world(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-test-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const n of ["pct", "pvesm", "pveam", "pvesh", "id"]) {
    fs.writeFileSync(path.join(bin, n), FAKE, { mode: 0o755 });
  }
  fs.mkdirSync(path.join(dir, "state"));
  fs.mkdirSync(path.join(dir, "pve"));
  fs.mkdirSync(path.join(dir, "tmp"));
  fs.writeFileSync(path.join(dir, "meminfo"), `MemTotal: 33000000 kB\nMemAvailable: ${extra.memKb ?? 20000000} kB\n`);
  const state = path.join(dir, "state");
  const run = (args, input, env = {}, bashArgs = []) => {
    const r = spawnSync("bash", [...bashArgs, SETUP, ...args], {
      input, encoding: "utf8", timeout: 60_000,
      env: {
        PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: path.join(dir, "tmp"), FAKE_STATE: state,
        PVE_DIR: path.join(dir, "pve"), MEMINFO: path.join(dir, "meminfo"), ...extra.env, ...env,
      },
    });
    return { ...r, out: r.stdout + r.stderr };
  };
  const calls = () => (fs.existsSync(path.join(state, "argv.log")) ? fs.readFileSync(path.join(state, "argv.log"), "utf8").trim().split("\n").map((l) => l.split("\t")) : []);
  const changes = () => calls().filter((c) => (c[0] === "pct" && ["create", "start", "set", "push"].includes(c[1])) || (c[0] === "pveam" && ["update", "download"].includes(c[1])) || (c[0] === "pct" && c[1] === "exec" && c.slice(2).join(" ").includes("apt-get")));
  const stdinLogs = () => fs.readdirSync(state).filter((f) => f.startsWith("stdin-")).sort().map((f) => fs.readFileSync(path.join(state, f), "utf8"));
  return { dir, state, run, calls, changes, stdinLogs, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const ANSWERS = (yes = "yes") => `${yes}\n${PASSWORD}\n${PASSWORD}\n${KEY}\n${TOKEN}\n`;

test("happy path: container made with the right options, all checks pass, secrets only through standard input", () => {
  const w = world();
  const r = w.run([], ANSWERS());
  assert.equal(r.status, 0, r.out);
  const create = w.calls().find((c) => c[0] === "pct" && c[1] === "create");
  const line = create.join(" ");
  for (const part of ["104", "local:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst", "--hostname code", "--unprivileged 1", "--features nesting=1", "--cores 4", "--memory 8192", "--swap 1024", "--rootfs nvme-vm:60", "--net0 name=eth0,bridge=vmbr0,ip=dhcp", "--onboot 1", "--startup order=4"]) {
    assert.ok(line.includes(part), `${part} missing in: ${line}`);
  }
  assert.match(r.out, /7 passed|passed, 0 failed/);
  assert.match(r.out, /192\.0\.2\.10/);
  assert.match(r.out, /PASS .*sudo/);
  // files pushed
  for (const f of ["opencode.json", "office.js", "gate.mjs", "nftables.conf", "code-gate.service", "code-server.service"]) {
    assert.ok(fs.existsSync(path.join(w.state, `pushed-${f}`)), f);
  }
  // the old container ID was not used by anything else, and nothing was destroyed
  assert.ok(!w.calls().some((c) => c.includes("destroy")));
  // secrets: not in any argument, not in the output, only in the three standard-input writes
  const argv = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  for (const s of [PASSWORD, KEY, TOKEN]) { assert.ok(!argv.includes(s), `${s} in an argument`); assert.ok(!r.out.includes(s), `${s} in the output`); }
  const logs = w.stdinLogs();
  assert.equal(logs.length, 3);
  assert.ok(logs[0].includes(`PASSWORD=${PASSWORD}`) && logs[0].includes("/etc/code-server/env"));
  assert.ok(logs[1].includes(KEY) && logs[1].includes("/etc/code-gate/openwebui-key"));
  assert.ok(logs[2].includes(TOKEN) && logs[2].includes("/etc/code-gate/office-token"));
  // no file on the host holds a secret (the state folder is the fake container's, so it is left out)
  for (const f of fs.readdirSync(path.join(w.dir, "tmp"))) assert.fail(`a file was left in the temp folder: ${f}`);
  assert.deepEqual(fs.readdirSync(path.join(w.dir)).sort(), ["bin", "meminfo", "pve", "state", "tmp"]);
  w.done();
});

test("the warm-up of OpenCode runs as coder with a time limit, after the services", () => {
  const w = world();
  const r = w.run([], ANSWERS());
  assert.equal(r.status, 0, r.out);
  const i = w.calls().findIndex((c) => c.join(" ").includes("opencode run"));
  const start = w.calls().findIndex((c) => c.join(" ").includes("systemctl restart code-server.service"));
  assert.ok(i > start && start > 0);
  const text = w.calls()[i].join(" ");
  assert.match(text, /timeout -s KILL "\$WARM_LIMIT" runuser -u coder -- env HOME=\/home\/coder PATH="\$PATH"/);
  assert.ok(w.calls().some((c) => c.join(" ").includes("WARM_LIMIT=900")), "with a key the limit is 900 s");
  assert.match(r.out, /Warming up OpenCode/);
  w.done();
});

test("a failing warm-up is a warning, not a failure of the setup", () => {
  const w = world({ env: { FAKE_FAIL_ON: "test -d /home/coder/.config/opencode/node_modules" } });
  const r = w.run([], ANSWERS());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /WARNING: the warm-up did not finish/);
  assert.match(r.out, /passed, 0 failed/);
  assert.ok(!r.out.includes("pct destroy"));
  w.done();
});

test("an empty key and token are fine: nothing is written for them, the gate check says 503", () => {
  const w = world();
  const r = w.run([], `yes\n${PASSWORD}\n${PASSWORD}\n\n\n`);
  assert.equal(r.status, 0, r.out);
  assert.equal(w.stdinLogs().length, 1);
  assert.match(r.out, /503: no Open WebUI key yet/);
  assert.match(r.out, /skip .*openwebui-key/);
  w.done();
});

test("flags and environment change the settings", () => {
  const w = world();
  const r = w.run(["--ctid", "110", "--name", "dev", "--memory", "4096", "--disk", "30", "--storage", "other"], ANSWERS(), { CORES: "2" });
  assert.equal(r.status, 0, r.out);
  const line = w.calls().find((c) => c[0] === "pct" && c[1] === "create").join(" ");
  for (const part of ["create\t110".replace("\t", " "), "--hostname dev", "--memory 4096", "--rootfs other:30", "--cores 2"]) assert.ok(line.includes(part), part + " / " + line);
  w.done();
});

test("the CTID exists: stop, nothing changed", () => {
  const w = world({ env: { FAKE_EXISTS: "104" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /ID 104 is already used/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("the ID is used by a guest on another node (seen by pvesh only): stop", () => {
  const w = world({ env: { FAKE_GUESTS: '[{"vmid":104,"name":"other-vm"}]' } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /already used/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("the name exists: stop, nothing changed", () => {
  const w = world({ env: { FAKE_GUESTS: '[{"vmid":100,"name":"code"}]' } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /named 'code' exists/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("too little memory: stop and say what is free and what is needed", () => {
  const w = world({ memKb: 6 * 1024 * 1024 });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /6144 MB available/);
  assert.match(r.out, /10240 MB are needed/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("exactly enough memory is accepted", () => {
  const w = world({ memKb: (8192 + 2048) * 1024 });
  assert.equal(w.run([], ANSWERS()).status, 0);
  w.done();
});

test("no room on the storage: stop", () => {
  const w = world({ env: { FAKE_AVAIL_KB: String(10 * 1024 * 1024) } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /not enough room on 'nvme-vm': 10 GB free, 60 GB wanted/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("a storage that does not exist: stop", () => {
  const w = world();
  const r = w.run(["--storage", "nope"], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /does not exist/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("not a Proxmox host: stop", () => {
  const w = world();
  const r = w.run([], ANSWERS(), { PVE_DIR: path.join(w.dir, "nothing") });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /not a Proxmox/);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("answering no (or anything but yes) changes nothing and asks for no secret", () => {
  for (const answer of ["no", "", "y es", "nope"]) {
    const w = world();
    const r = w.run([], `${answer}\n${PASSWORD}\n${PASSWORD}\n${KEY}\n${TOKEN}\n`);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Nothing was changed/);
    assert.deepEqual(w.changes(), []);
    assert.ok(!r.out.includes("Password for the editor"));
    w.done();
  }
});

test("the template is downloaded only after the yes", () => {
  let w = world({ env: { FAKE_TEMPLATE: "0" } });
  let r = w.run([], "no\n");
  assert.match(r.out, /will be downloaded with pveam/);
  assert.deepEqual(w.changes(), []);
  w.done();
  w = world({ env: { FAKE_TEMPLATE: "0" } });
  r = w.run([], ANSWERS());
  assert.equal(r.status, 0, r.out);
  const names = w.calls().filter((c) => c[0] === "pveam").map((c) => c[1]);
  assert.deepEqual(names.filter((n) => n !== "list"), ["update", "available", "download"]);
  assert.ok(w.calls().some((c) => c[0] === "pct" && c[1] === "create"));
  w.done();
});

test("a failing template download stops before a container exists, with no removal hint", () => {
  const w = world({ env: { FAKE_TEMPLATE: "0", FAKE_FAIL_ON: "pveam download" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.ok(!r.out.includes("pct destroy"));
  assert.ok(!w.calls().some((c) => c[0] === "pct" && c[1] === "create"));
  w.done();
});

test("a failing install step: says which step, prints the removal command, never runs it", () => {
  const w = world({ env: { FAKE_FAIL_ON: "apt-get install -y -qq --no-install-recommends" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /failed at this step: Installing packages/);
  assert.match(r.out, /pct stop 104; pct destroy 104 --purge/);
  assert.match(r.out, /NOT removed by this script/);
  assert.ok(!w.calls().some((c) => c.includes("destroy") || c.includes("stop")), "something was stopped or destroyed");
  const argv = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  for (const s of [PASSWORD, KEY, TOKEN]) { assert.ok(!argv.includes(s)); assert.ok(!r.out.includes(s)); }
  assert.equal(w.stdinLogs().length, 0); // it failed before any secret was written
  w.done();
});

test("a failing container creation prints the removal command too", () => {
  const w = world({ env: { FAKE_FAIL_ON: "pct start" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /failed at this step: Starting it/);
  assert.match(r.out, /pct destroy 104 --purge/);
  w.done();
});

test("a failing last step (services) names that step, and secrets are still not shown", () => {
  const w = world({ env: { FAKE_FAIL_ON: "nft -c -f" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /Starting the firewall and the services/);
  for (const s of [PASSWORD, KEY, TOKEN]) assert.ok(!r.out.includes(s));
  w.done();
});

test("password rules: a mismatch, a short one and odd characters are asked again", () => {
  const w = world();
  const r = w.run([], `yes\nabc\nabc\nthis-is-long-enough-1\nnot-the-same-123456\nspace in it 123456\nspace in it 123456\n${PASSWORD}\n${PASSWORD}\n\n\n`);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Too short/);
  assert.match(r.out, /do not match/);
  assert.match(r.out, /Use only letters/);
  assert.ok(w.stdinLogs()[0].includes(`PASSWORD=${PASSWORD}`));
  w.done();
});

test("a key with a space is refused before anything is made", () => {
  const w = world();
  const r = w.run([], `yes\n${PASSWORD}\n${PASSWORD}\nbad key\n\n`);
  assert.notEqual(r.status, 0);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("set-ai-key, set-office-token and set-password: through standard input, for a container with the marker", () => {
  const w = world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1" } });
  let r = w.run(["set-ai-key"], "new-key-ABC123\n");
  assert.equal(r.status, 0, r.out);
  r = w.run(["set-office-token"], "new-token-XYZ789\n");
  assert.equal(r.status, 0, r.out);
  r = w.run(["set-password"], `${PASSWORD}\n${PASSWORD}\n`);
  assert.equal(r.status, 0, r.out);
  const logs = w.stdinLogs();
  assert.ok(logs[0].includes("new-key-ABC123") && logs[0].includes("openwebui-key"));
  assert.ok(logs[1].includes("new-token-XYZ789") && logs[1].includes("office-token"));
  assert.ok(logs[2].includes(`PASSWORD=${PASSWORD}`));
  assert.ok(w.calls().some((c) => c.join(" ").includes("systemctl restart code-server.service")));
  const argv = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  for (const s of ["new-key-ABC123", "new-token-XYZ789", PASSWORD]) assert.ok(!argv.includes(s));
  w.done();
});

test("the set-* commands and check refuse a container without the marker, and a missing one", () => {
  let w = world({ env: { FAKE_EXISTS: "104" } });
  for (const cmd of ["set-ai-key", "set-password", "check"]) {
    const r = w.run([cmd], "secret-value-123456\nsecret-value-123456\n");
    assert.notEqual(r.status, 0);
    assert.match(r.out, /marker/);
  }
  assert.equal(w.stdinLogs().length, 0);
  w.done();
  w = world();
  const r = w.run(["check"], "");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /there is no container 104/);
  w.done();
});

test("check: passes on a good container and fails, with exit 1, when the firewall does not refuse", () => {
  let w = world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1", FAKE_GATE_CODE: "200" } });
  let r = w.run(["check"], "");
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /0 failed/);
  assert.match(r.out, /the model list comes back \(200\)/);
  w.done();
  w = world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1", FAKE_PRIVATE_RC: "28", FAKE_SUDO: "1" } });
  r = w.run(["check"], "");
  assert.equal(r.status, 1);
  assert.match(r.out, /FAIL .*private IPv4 address \(curl exit 28, wanted 7\)/);
  assert.match(r.out, /FAIL .*sudo/);
  w.done();
});

test("an unknown command or option is refused", () => {
  const w = world();
  assert.notEqual(w.run(["frobnicate"], "").status, 0);
  assert.notEqual(w.run(["--bogus"], "").status, 0);
  assert.deepEqual(w.changes(), []);
  w.done();
});

test("setup.sh has no 'destroy' that it would run", () => {
  const text = fs.readFileSync(SETUP, "utf8");
  const code = text.split("\n").filter((l) => !/^\s*#/.test(l) && !/printf/.test(l));
  assert.ok(!code.some((l) => /pct (stop|destroy)|qm destroy|rm -rf \/(?!var\/tmp)/.test(l)), "found a destroy in the code");
});

// ---- the fix round ----

test("LC_ALL=C is set before anything is read, and keys with every kind of printable character are accepted", () => {
  const text = fs.readFileSync(SETUP, "utf8");
  const at = text.indexOf("export LC_ALL=C ");
  assert.ok(at > 0, "export LC_ALL=C missing");
  assert.ok(at < text.indexOf("valid_secret()"), "LC_ALL must be set before the functions are used");
  assert.ok(at < text.indexOf("ask_hidden()"));
  const key = "AZaz09~}{|`_[]^-=+.,:;@%!#\"'/<>?*&()";
  for (const locale of ["C.utf8", "en_US.UTF-8"]) {
    const w = world();
    const r = w.run([], `yes\n${PASSWORD}\n${PASSWORD}\n${key}\n\n`, { LC_ALL: locale, LANG: locale });
    assert.equal(r.status, 0, r.out);
    assert.ok(w.stdinLogs()[1].includes(key));
    w.done();
  }
});

test("the resolver step: Proxmox is told to leave resolv.conf alone, the link is unconditional, systemd-resolved is installed", () => {
  const w = world();
  const r = w.run([], ANSWERS());
  assert.equal(r.status, 0, r.out);
  const all = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  assert.match(all, /touch \/etc\/\.pve-ignore\.resolv\.conf/);
  assert.match(all, /ln -sf \/run\/systemd\/resolve\/stub-resolv\.conf \/etc\/resolv\.conf/);
  assert.ok(!/if ! grep -q '\^nameserver 127\.0\.0\.53'/.test(all), "the link must not depend on a grep");
  assert.match(all, /--no-install-recommends[^\n]*systemd-resolved/);
  assert.ok(all.indexOf("systemd-resolved") < all.indexOf("touch /etc/.pve-ignore.resolv.conf"));
  assert.match(r.out, /PASS .*resolv\.conf points at the local resolver/);
  assert.match(r.out, /PASS .*coder can look up a name/);
  assert.match(r.out, /PASS .*finds opencode, node and uv/);
  assert.match(r.out, /PASS .*public IPv6/);
  w.done();
});

test("every in-container script has a full PATH and a UTF-8 locale; the warm-up too", () => {
  const w = world();
  w.run([], ANSWERS());
  const all = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  assert.match(all, /export PATH=\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin/);
  assert.match(all, /export LC_ALL=C\.UTF-8/);
  const text = fs.readFileSync(SETUP, "utf8");
  assert.match(text, /OpenCode said \(last lines\)/);
  assert.match(text, /tail -n 8 "\$out"/);
  w.done();
});

test("without a key the warm-up uses the shorter limit and still judges by what was installed", () => {
  const w = world();
  const r = w.run([], `yes\n${PASSWORD}\n${PASSWORD}\n\n\n`);
  assert.equal(r.status, 0, r.out);
  const warm = w.calls().filter((c) => c.join(" ").includes("opencode run"));
  assert.equal(warm.length > 0, true);
  // the assignment lines of that one script (a call is split by newlines in the log, so look at the neighbours)
  const log = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  const script = log.slice(log.lastIndexOf("set -euo pipefail", log.indexOf("opencode run")), log.indexOf("opencode run"));
  assert.match(script, /WARM_LIMIT=300/);
  assert.ok(!/WARM_LIMIT=900/.test(script));
  assert.match(r.out, /at most 5\)/);
  w.done();
});

test("a failed pct create: look at pct config, no destroy command, and nothing is started", () => {
  const w = world({ env: { FAKE_FAIL_ON: "pct create" } });
  const r = w.run([], ANSWERS());
  assert.notEqual(r.status, 0);
  assert.match(r.out, /pct config 104/);
  assert.ok(!r.out.includes("pct destroy"));
  assert.ok(!r.out.includes("half made"));
  assert.ok(!w.calls().some((c) => c[0] === "pct" && c[1] === "start"));
  w.done();
});

test("bash -x never shows a secret", () => {
  const w = world();
  const r = w.run([], ANSWERS(), {}, ["-x"]);
  assert.equal(r.status, 0, r.out);
  for (const s of [PASSWORD, KEY, TOKEN]) assert.ok(!r.out.includes(s), "a secret is in the trace");
  assert.ok(!/^\+ /m.test(r.out), "the trace is still on");
  const argv = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  for (const s of [PASSWORD, KEY, TOKEN]) assert.ok(!argv.includes(s));
  // also with the trace asked for by the environment
  const w2 = world();
  const r2 = w2.run([], ANSWERS(), { SHELLOPTS: "xtrace" });
  for (const s of [PASSWORD, KEY, TOKEN]) assert.ok(!r2.out.includes(s), "a secret is in the SHELLOPTS trace");
  w.done(); w2.done();
});

test("a closed stdin ends the questions at once: no loop, nothing made", () => {
  for (const input of ["yes\n", `yes\n${PASSWORD}\n`, `yes\n${PASSWORD}\n${PASSWORD}\n`]) {
    const w = world();
    const r = w.run([], input);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /stdin is closed/);
    assert.deepEqual(w.changes(), []);
    w.done();
  }
});

test("numbers with leading zeros are refused", () => {
  for (const args of [["--ctid", "0104"], ["--cores", "04"], ["--memory", "08192"], ["--disk", "060"]]) {
    const w = world();
    const r = w.run(args, ANSWERS());
    assert.notEqual(r.status, 0, args.join(" "));
    assert.match(r.out, /leading zeros/);
    assert.deepEqual(w.changes(), []);
    w.done();
  }
});

test("update-files: the files again, the resolver step, the syntax check before the firewall loads, three restarts, the checks, and no secret", () => {
  const w = world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1", FAKE_GATE_CODE: "200" } });
  const r = w.run(["update-files"], ""); // no input at all: it asks for nothing
  assert.equal(r.status, 0, r.out);
  const pushed = w.calls().filter((c) => c[0] === "pct" && c[1] === "push").map((c) => c[4]);
  assert.deepEqual(pushed.sort(), ["/etc/nftables.conf.new", "/etc/opencode/office.js", "/etc/opencode/opencode.json", "/etc/profile.d/code-workspace.sh", "/etc/systemd/system/code-gate.service", "/etc/systemd/system/code-server.service", "/usr/local/lib/code-gate/gate.mjs"]);
  const script = w.calls().map((c) => c.join(" ")).join("\n");
  assert.ok(script.includes("touch /etc/.pve-ignore.resolv.conf"));
  const i = script.indexOf("nft -c -f /etc/nftables.conf");
  assert.ok(i > 0 && i < script.indexOf("systemctl restart nftables.service"));
  for (const u of ["nftables", "code-gate", "code-server"]) assert.ok(script.includes(`systemctl restart ${u}.service`), u);
  assert.ok(script.includes("systemctl daemon-reload"));
  assert.match(r.out, /0 failed/);
  assert.equal(w.stdinLogs().length, 0, "no secret may be written or touched");
  assert.ok(!script.includes("/etc/code-gate/openwebui-key") || !/rm |cat >/.test(script.split("\n").filter((l) => l.includes("openwebui-key")).join("")));
  assert.ok(!r.out.includes("Password for the editor"));
  assert.ok(!script.includes("opencode run"), "no warm-up here");
  assert.ok(!w.calls().some((c) => c.includes("create") || c.includes("destroy")));
  w.done();
});

test("update-files refuses a container without the marker or a missing one, and a folder with a file missing", () => {
  let w = world({ env: { FAKE_EXISTS: "104" } });
  let r = w.run(["update-files"], "");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /marker/);
  assert.equal(w.calls().filter((c) => c[1] === "push").length, 0);
  w.done();
  w = world();
  r = w.run(["update-files"], "");
  assert.match(r.out, /there is no container 104/);
  w.done();
});

test("update-files stops, naming the step, when the firewall file does not pass the syntax check", () => {
  const w = world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1", FAKE_FAIL_ON: "nft -c -f" } });
  const r = w.run(["update-files"], "");
  assert.notEqual(r.status, 0);
  // the check and the restart are in one script with set -e: the check comes first, so a failure stops before the reload
  const log = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  assert.ok(log.indexOf("nft -c -f /etc/nftables.conf") < log.indexOf("systemctl restart nftables.service"));
  assert.match(r.out, /It failed at this step: Starting the firewall and the services/);
  assert.ok(!r.out.includes("destroy"));
  w.done();
});

test("the firewall file: coder asks only the local resolver and has no IPv6", () => {
  const nft = fs.readFileSync(new URL("../files/nftables.conf", import.meta.url), "utf8");
  const coderLines = nft.split("\n").filter((l) => /meta skuid coder/.test(l) && !/^\s*#/.test(l));
  assert.ok(coderLines.some((l) => /oifname "lo".*127\.0\.0\.53, 127\.0\.0\.54.*th dport 53 accept/.test(l)));
  assert.ok(!coderLines.some((l) => /dport 53/.test(l) && !/oifname "lo"/.test(l)), "coder must not ask any other DNS server");
  assert.ok(coderLines.some((l) => /meta nfproto ipv6 reject/.test(l)));
  assert.ok(coderLines.some((l) => /tcp dport \{ 22, 443 \} accept/.test(l)));
});

// ---- set-addresses and the address checks ----

const ours = (env = {}) => world({ env: { FAKE_EXISTS: "104", FAKE_MARKER: "1", ...env } });
const envWrites = (w) => w.stdinLogs().filter((l) => l.includes("/etc/code-gate.env"));
const body = (log) => log.split("\n").slice(1).join("\n");

test("set-addresses: writes the file atomically with the right owner and mode, restarts the gate, runs the checks", () => {
  const w = ours();
  const r = w.run(["set-addresses", "--ai-url", "http://ai-box:8080", "--office-url", "http://office.example"], "");
  assert.equal(r.status, 0, r.out);
  const writes = envWrites(w);
  assert.equal(writes.length, 1);
  assert.equal(body(writes[0]), "GATE_AI_URL=http://ai-box:8080\nGATE_OFFICE_URL=http://office.example\n");
  const head = writes[0].split("\n")[0];
  assert.match(head, /umask 022; cat > \/etc\/code-gate\.env\.new && chown root:root \/etc\/code-gate\.env\.new && chmod 0644 \/etc\/code-gate\.env\.new && mv \/etc\/code-gate\.env\.new \/etc\/code-gate\.env/);
  const log = w.calls().map((c) => c.join(" "));
  const wrote = log.findIndex((l) => l.includes("cat > /etc/code-gate.env.new"));
  const restart = log.findIndex((l) => l.includes("systemctl restart code-gate.service"));
  assert.ok(wrote > 0 && restart > wrote, "the gate is restarted after the file is written");
  assert.match(r.out, /PASS .*the gate reaches the chat page/);
  assert.match(r.out, /PASS .*the gate reaches the agent office/);
  assert.equal(w.stdinLogs().filter((l) => /PASSWORD=|openwebui-key|office-token/.test(l)).length, 0, "no secret is touched");
  assert.ok(!r.out.includes("Password"), "asks for nothing");
  w.done();
});

test("set-addresses: an option that is left out keeps the value that is there", () => {
  let w = ours({ FAKE_ENV_FILE: "GATE_AI_URL=http://old-ai:8080\nGATE_OFFICE_URL=http://old-office\n" });
  let r = w.run(["set-addresses", "--office-url", "https://new-office.example"], "");
  assert.equal(r.status, 0, r.out);
  assert.equal(body(envWrites(w)[0]), "GATE_AI_URL=http://old-ai:8080\nGATE_OFFICE_URL=https://new-office.example\n");
  w.done();
  w = ours({ FAKE_ENV_FILE: "GATE_AI_URL=http://old-ai:8080\nGATE_OFFICE_URL=http://old-office\n" });
  r = w.run(["set-addresses", "--ai-url", "http://other-ai:8080"], "");
  assert.equal(body(envWrites(w)[0]), "GATE_AI_URL=http://other-ai:8080\nGATE_OFFICE_URL=http://old-office\n");
  w.done();
  // only one set: only that line is written (the other one stays the default in gate.mjs)
  w = ours();
  w.run(["set-addresses", "--ai-url", "http://only-ai:8080"], "");
  assert.equal(body(envWrites(w)[0]), "GATE_AI_URL=http://only-ai:8080\n");
  w.done();
});

test("set-addresses: a damaged line in the old file is not carried over", () => {
  const w = ours({ FAKE_ENV_FILE: "GATE_AI_URL=http://evil/path with spaces\nGATE_OFFICE_URL=http://fine-office\nOTHER=1\n" });
  const r = w.run(["set-addresses", "--ai-url", "http://ai-box:8080"], "");
  assert.equal(r.status, 0, r.out);
  assert.equal(body(envWrites(w)[0]), "GATE_AI_URL=http://ai-box:8080\nGATE_OFFICE_URL=http://fine-office\n");
  w.done();
});

test("set-addresses: odd addresses are refused before anything is written or restarted", () => {
  const bad = [
    "ftp://host", "http://", "host", "http://host/", "http://host/path", "http://user@host", "http://user:pw@host:80", "http://host:",
    "http://host:0", "http://host:99999", "http://host:08080", "http://host:1", "http://host:22", "http://host:7070", "http://host:8081", "https://host:65535", "http://host:81", "http://host:4430", "http://host:80800", "https://host?x=1", "http://host#a", "http://ho st", "http://host;id", "http://host$(id)",
    "http://[::1]:80", "http://-host", "http://host-", "http://host\\evil", "javascript:alert(1)", "http://host:80:80", "", " http://host",
  ];
  for (const u of bad) {
    for (const opt of ["--ai-url", "--office-url"]) {
      const w = ours();
      const r = w.run(["set-addresses", opt, u], "");
      assert.notEqual(r.status, 0, `${opt} '${u}' was accepted`);
      assert.deepEqual(envWrites(w), [], u);
      assert.ok(!w.calls().some((c) => c.join(" ").includes("systemctl restart code-gate")), u);
      w.done();
    }
  }
  // one good and one bad: nothing is done
  const w = ours();
  assert.notEqual(w.run(["set-addresses", "--ai-url", "http://good:8080", "--office-url", "http://bad/path"], "").status, 0);
  assert.deepEqual(envWrites(w), []);
  w.done();
});

test("set-addresses: good forms are accepted (http or https, a host name or an IPv4 address, an optional port)", () => {
  for (const u of ["http://ai-box", "https://ai.example.org", "http://192.0.2.5:8080", "http://host:80", "https://a.b-c.d:443", "http://host:8080"]) {
    const w = ours();
    const r = w.run(["set-addresses", "--ai-url", u], "");
    assert.equal(r.status, 0, `${u}: ${r.out}`);
    assert.equal(body(envWrites(w)[0]), `GATE_AI_URL=${u}\n`);
    w.done();
  }
});

test("set-addresses: needs an option, and a container with the marker", () => {
  let w = ours();
  let r = w.run(["set-addresses"], "");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /at least one of --ai-url and --office-url/);
  w.done();
  w = world({ env: { FAKE_EXISTS: "104" } });
  r = w.run(["set-addresses", "--ai-url", "http://x"], "");
  assert.notEqual(r.status, 0);
  assert.match(r.out, /marker/);
  assert.deepEqual(envWrites(w), []);
  w.done();
  w = world();
  r = w.run(["set-addresses", "--ai-url", "http://x"], "");
  assert.match(r.out, /there is no container 104/);
  w.done();
});

test("update-files and check leave /etc/code-gate.env alone", () => {
  const w = ours({ FAKE_ENV_FILE: "GATE_AI_URL=http://old-ai:8080\n" });
  assert.equal(w.run(["update-files"], "").status, 0);
  assert.equal(w.run(["check"], "").status, 0);
  assert.deepEqual(envWrites(w), []);
  assert.ok(!w.calls().some((c) => c[1] === "push" && c.join(" ").includes("code-gate.env")));
  const all = w.calls().map((c) => c.join(" ")).join("\n");
  assert.ok(!/(rm|mv|cat >|tee)[^\n]*code-gate\.env/.test(all), "the file is written or removed");
  w.done();
});

test("the checks: a gate that can't reach the chat page or the office fails, with the hint set-addresses", () => {
  for (const env of [{ FAKE_AI_CODE: "000" }, { FAKE_OFFICE_CODE: "000" }, { FAKE_AI_CODE: "502", FAKE_OFFICE_CODE: "404" }]) {
    const w = ours(env);
    const r = w.run(["check"], "");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL .*the gate reaches the (chat page|agent office) \(got '\d+'.*setup\.sh set-addresses\)/);
    w.done();
  }
  const w = ours();
  const r = w.run(["check"], "");
  assert.equal(r.status, 0);
  assert.match(r.out, /PASS .*the gate reaches the chat page \(\/health is 200\)/);
  assert.match(r.out, /PASS .*the gate reaches the agent office \(\/healthz is 200\)/);
  w.done();
});

test("the address checks run as user gate and need no key (they are in the check without any key set)", () => {
  const w = ours();
  w.run(["check"], "");
  const all = w.calls().map((c) => c.join(" ")).join("\n");
  assert.match(all, /runuser -u gate -- curl[^\n]*\/health/);
  assert.match(all, /runuser -u gate -- curl[^\n]*\/healthz/);
  assert.ok(!/authorization|Bearer/i.test(all));
  w.done();
});

test("the unit reads /etc/code-gate.env if it exists, and the gate may use ports 80, 443 and 8080", () => {
  const unit = fs.readFileSync(new URL("../files/code-gate.service", import.meta.url), "utf8");
  assert.match(unit, /^EnvironmentFile=-\/etc\/code-gate\.env$/m);
  const gate = fs.readFileSync(new URL("../files/gate.mjs", import.meta.url), "utf8");
  assert.match(gate, /GATE_AI_URL \|\| "https:\/\/ai\.lab\.crimsonbadger\.org"/);
  assert.match(gate, /GATE_OFFICE_URL \|\| "https:\/\/office\.lab\.crimsonbadger\.org"/);
  const nft = fs.readFileSync(new URL("../files/nftables.conf", import.meta.url), "utf8");
  assert.ok(nft.split("\n").some((l) => /^\s*meta skuid gate tcp dport \{ 80, 443, 8080 \} accept/.test(l)));
  assert.ok(!nft.split("\n").some((l) => /meta skuid coder.*(80|8080)/.test(l) && !/oifname "lo"/.test(l) && !/^\s*#/.test(l)), "coder gets no new port");
});

test("the firewall file goes in under a temporary name, is checked there, and only then replaces the rules in use (create and update-files)", () => {
  const order = (log) => {
    const a = log.indexOf("nft -c -f /etc/nftables.conf.new");
    const b = log.indexOf("mv /etc/nftables.conf.new /etc/nftables.conf\n");
    const c = log.indexOf("systemctl restart nftables.service");
    assert.ok(a > 0 && b > a && c > b, `order: check ${a}, move ${b}, restart ${c}`);
    assert.ok(!/nft -c -f \/etc\/nftables\.conf\s/.test(log.replace(/\/etc\/nftables\.conf\.new/g, "")), "only the new file is checked");
  };
  let w = world();
  assert.equal(w.run([], ANSWERS()).status, 0);
  let log = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  order(log);
  const pushes = w.calls().filter((c) => c[0] === "pct" && c[1] === "push").map((c) => c[4]);
  assert.ok(pushes.includes("/etc/nftables.conf.new") && !pushes.includes("/etc/nftables.conf"));
  w.done();
  w = ours();
  assert.equal(w.run(["update-files"], "").status, 0);
  order(fs.readFileSync(path.join(w.state, "argv.log"), "utf8"));
  w.done();
});

test("a firewall file that fails the check is not moved into place", () => {
  const w = ours({ FAKE_FAIL_ON: "nft -c -f" });
  const r = w.run(["update-files"], "");
  assert.notEqual(r.status, 0);
  // the check and the move are one script with set -e: the check is first, so the move is never reached
  const log = fs.readFileSync(path.join(w.state, "argv.log"), "utf8");
  assert.ok(log.indexOf("nft -c -f /etc/nftables.conf.new") < log.indexOf("mv /etc/nftables.conf.new"));
  assert.match(r.out, /It failed at this step: Starting the firewall and the services/);
  w.done();
});
