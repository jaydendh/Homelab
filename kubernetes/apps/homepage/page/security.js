// The Security tab: findings to review, the SOC's alerts, what is checked, and the chat with the
// agents. The security hub answers, and only after a password. Much of the text here comes from
// scans or from the AI, so all of it goes through `html`.
import { $, $$, ago, fill, html, moment, plural } from "./dom.js";

const EVERY = 10000, FAST = 1500;
const LEVELS = ["critical", "high", "medium", "low"];
const NAMES = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const SOURCES = { image: "Apps", host: "Machines", cluster: "Cluster", network: "Network", agent: "Found by the agents" };
const VERDICT = { real: "thinks this is real", harmless: "thinks this is harmless", unsure: "is not sure" };
const ORDER = 12;

let state = null, talk = null, open = false, shown = false, details = {}, problem = "";
const pick = { state: "open", source: "", room: "team", more: ORDER, id: null };

async function call(what, body) {
  try {
    const answer = await fetch(`/api/security/${what}`, { cache: "no-store", signal: AbortSignal.timeout(15000), ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await answer.text();
    let value = {};
    try { value = JSON.parse(text); } catch { /* the homepage's own plain words */ }
    return { status: answer.status, value };
  } catch {
    return { status: 0, value: {} };
  }
}

const badge = (level) => html`<span class="lvl ${level}">${NAMES[level]}</span>`;
const agent = (id) => state?.agents.find((a) => a.id === id);

// ---- findings ----

const evidence = (list) => {
  if (!list?.length) return "";
  if (typeof list[0] === "object" && "package" in list[0]) return html`<div class="tablebox" tabindex="0"><table><thead><tr><th>Hole</th><th>In</th><th>Installed</th><th>Fixed in</th></tr></thead><tbody>${list.map((h) => html`<tr><td>${badge(h.severity)} ${h.id}${h.exploited && html` <b class="bad">used in attacks</b>`}<small>${h.title}</small></td><td>${h.package}</td><td>${h.have}</td><td>${h.fixed || "No fix yet"}</td></tr>`)}</tbody></table></div>`;
  return html`<pre class="proof">${list.map((e) => (typeof e === "object" ? `${e.topic}: ${e.quote}` : e)).join("\n")}</pre>`;
};

function one(f) {
  const isOpen = pick.id === f.id, d = details[f.id];
  return html`<li class="find ${isOpen ? "up" : ""}"><button class="sumline" data-open="${f.id}" aria-expanded="${isOpen}">${badge(f.severity)}<span><b>${f.title}</b><small>${f.source === "agent" ? `Found by ${agent(f.by)?.name ?? "an agent"}, please check it` : SOURCES[f.source] ?? f.source}${f.exploited ? ", used in real attacks" : ""}, ${pick.state === "gone" ? `fixed ${moment(f.last * 1000)}` : `first seen ${moment(f.first * 1000)}`}</small></span></button>
${isOpen && html`<div class="fmore"><p>${f.why}</p><h3>What to do</h3><p>${f.fix}</p>${f.source === "image" && html`<p class="sub">Used by ${f.target}</p>`}
${f.opinion && html`<blockquote><b>${agent(f.by)?.name ?? "An agent"}</b>${f.opinion}</blockquote>`}
${d ? evidence(d.evidence) : html`<p class="sub">Loading the details</p>`}${d && f.count > d.evidence.length && d.evidence.length > 1 && html`<p class="sub">The ${d.evidence.length} worst of ${f.count} are listed.</p>`}
${f.state !== "gone" && html`<label class="notel">Note<input id="fnote" maxlength="500" value="${f.note}" placeholder="Why, or what is left"></label><div class="acts">${[["open", "To review"], ["working", "I'm working on it"], ["accepted", "Accept the risk"]].filter(([s]) => s !== f.state).map(([s, t]) => html`<button class="btn" data-review="${s}">${t}</button>`)}<button class="btn q" data-review="${f.state}">Save note</button><button class="btn q" data-ask="${f.id}">Ask the agents about it</button></div>`}</div>`}</li>`;
}

function findings() {
  const mine = state.findings.filter((f) => f.state === pick.state), here = mine.filter((f) => !pick.source || f.source === pick.source);
  const count = (s) => state.findings.filter((f) => f.state === s).length;
  $("#fcount").textContent = count("open") ? `${count("open")} to review` : "";
  for (const b of $$("#fstate button")) b.setAttribute("aria-pressed", b.dataset.state === pick.state);
  const kinds = Object.keys(SOURCES).filter((s) => mine.some((f) => f.source === s));
  fill($("#fsource"), kinds.length > 1 ? html`<button data-source="" aria-pressed="${!pick.source}">All ${mine.length}</button>${kinds.map((s) => html`<button data-source="${s}" aria-pressed="${pick.source === s}">${SOURCES[s]} ${mine.filter((f) => f.source === s).length}</button>`)}` : "");
  const none = { open: state.cover.some((c) => c.at) ? "Nothing left to review." : "The first checks have not finished yet.", working: "Nothing here. Mark a finding when you start on it.", accepted: "You have not accepted any risk.", gone: "Nothing was fixed in the last 30 days." }[pick.state];
  // while I type a note, the list must not be drawn again under my hands
  if (document.activeElement?.id === "fnote") return;
  fill($("#findings"), here.length ? html`<ul>${here.slice(0, pick.more).map(one)}</ul>${here.length > pick.more && html`<button class="btn" data-more>Show ${Math.min(ORDER, here.length - pick.more)} more</button>`}` : html`<p class="sub">${none}</p>`);
}

// ---- the rest ----

function summary() {
  const now = state.findings.filter((f) => f.state === "open" || f.state === "working");
  fill($("#sums"), html`${LEVELS.map((l) => html`<div class="lv ${l}"><b>${now.filter((f) => f.severity === l).length}</b><span>${NAMES[l]}</span></div>`)}`);
  fill($("#report"), state.daily ? html`<h2>Herald's daily report</h2><p>${state.daily.text}</p><p class="sub">${moment(state.daily.at * 1000)}</p>` : html`<h2>Daily report</h2><p class="sub">Herald writes the first one after the first checks, then every morning.</p>`);
  $("#secnow").textContent = state.scanning ? `Checking ${state.scanning.replace(/^(image|machine) /, "")}${state.queue ? `, ${state.queue} to go` : ""}` : state.agents.find((a) => a.doing)?.name ? `${state.agents.find((a) => a.doing).name}: ${state.agents.find((a) => a.doing).doing}` : "";
}

function alerts() {
  const list = state.alerts, fresh = list.filter((a) => a.state === "new");
  $("#acount").textContent = fresh.length ? `${fresh.length} new` : "";
  const d = state.discord;
  fill($("#discord"), d.alerts ? html`High and critical ones go to Discord <button class="btn q" data-test>Send a test</button>` : html`Discord is not connected yet`);
  const row = (a) => html`<li class="alarm ${a.state}">${badge(a.severity)}<div><b>${a.title}</b><p>${a.text}</p>${a.evidence.length > 0 && html`<pre class="proof">${a.evidence.join("\n")}</pre>`}${a.opinion && html`<blockquote><b>Watch ${VERDICT[a.verdict] ?? "says"}</b>${a.opinion}</blockquote>`}<small>${moment(a.last * 1000)}${a.count > 1 ? `, ${a.count} times` : ""}${a.told ? ", sent to Discord" : ""}</small></div><button class="btn q" data-alert="${a.id}" data-to="${a.state === "new" ? "closed" : "new"}">${a.state === "new" ? "Close" : "Open again"}</button></li>`;
  const closed = list.filter((a) => a.state !== "new");
  fill($("#alerts"), html`${fresh.length ? html`<ul>${fresh.map(row)}</ul>` : html`<p class="sub">Nothing suspicious right now. The SOC compares the cluster every two minutes and each machine every 15.</p>`}${closed.length > 0 && html`<details><summary>${plural(closed.length, "closed alert")}</summary><ul>${closed.slice(0, 40).map(row)}</ul></details>`}`);
}

function cover() {
  fill($("#cover"), html`${state.cover.map((c) => html`<li class="row"><div><b>${c.name}</b><small>${c.kind}</small>${c.error && html`<small class="bad">${c.error}</small>`}</div><small class="${c.ok === false ? "bad" : ""}">${c.ok == null ? "Not checked" : c.ok ? `${ago(state.now - c.at)} ago` : c.at ? `Problem, last good ${ago(state.now - c.at)} ago` : "Problem"}</small></li>`)}`);
}

// ---- the chat ----

function chat() {
  const team = (t) => state.agents.filter((a) => a.team === t);
  const chip = (id, name, busy) => html`<button data-room="${id}" aria-pressed="${pick.room === id}">${name}${busy && html`<i class="live" title="At work"></i>`}</button>`;
  fill($("#room"), html`${chip("team", "Everyone")}<span class="grp">Security</span>${team("security").map((a) => chip(a.id, a.name, a.doing))}<span class="grp">SOC</span>${team("soc").map((a) => chip(a.id, a.name, a.doing))}`);
  const a = agent(pick.room);
  $("#roomjob").textContent = a ? `${a.job}.${a.said ? ` Last said: ${a.said.text}` : ""}` : "The agent who knows most about it answers.";
  $("#aistate").textContent = state.ai.problem || `Runs on ${state.ai.model} at home. Nothing you write here leaves the lab.`;
  if (!talk) return;
  const box = $("#msgs"), low = box.scrollHeight - box.scrollTop - box.clientHeight < 60, busy = talk.busy.includes(pick.room);
  const mine = talk.messages.filter((m) => m.room === pick.room);
  fill(box, html`${mine.map((m) => html`<li class="${m.who === "me" ? "me" : ""}">${m.who !== "me" && html`<b>${agent(m.who)?.name ?? "Agent"}</b>`}<p>${m.text}</p>${m.steps.length > 0 && html`<details><summary>${plural(m.steps.length, "step")}</summary><ol>${m.steps.map((s) => html`<li>${s}</li>`)}</ol></details>`}</li>`)}${busy && html`<li class="busy">Reading and thinking</li>`}${!mine.length && !busy && html`<li class="hint">Ask what to fix first, what an alert means, or how to fix something. The agents can read everything on this page, and can't change anything in the lab.</li>`}`);
  $("#say button").disabled = busy;
  if (low) box.scrollTop = box.scrollHeight;
}

// ---- asking ----

function draw() {
  $("#gate").hidden = open || !shown;
  $("#sec").hidden = $("#secacts").hidden = !open || !state;
  $("#secnote").hidden = !problem;
  $("#secnote").textContent = problem;
  if (open && state) for (const part of [summary, findings, alerts, cover, chat]) part();
}

let busy = false, at = 0;
async function ask() {
  if (busy) return;
  busy = true;
  const [a, b] = await Promise.all([call("state"), call("chat")]);
  busy = false;
  at = Date.now();
  problem = "";
  if (a.status === 200) {
    open = true;
    shown = false;
    state = a.value;
    if (b.status === 200) talk = b.value;
  } else if (a.status === 401) {
    open = false;
    shown = a.value.ready !== false;
    state = talk = null;
    if (!shown) problem = "The security hub runs, but has no password yet, so it shows nothing. Its README has the steps.";
  } else {
    problem = open ? "The security hub does not answer, so this is what it said last." : "The security hub does not answer. It may still be starting.";
  }
  draw();
}
async function act(what, body) {
  const { status } = await call(what, body);
  await ask();
  return status === 200;
}

let here = false;
export function security(visible) {
  here = visible;
  if (visible) ask();
}

export function startSecurity() {
  setInterval(() => {
    if (here && !document.hidden && Date.now() - at >= (talk?.busy.length ? FAST : EVERY) && (open || problem)) ask();
  }, 500);
  $("#gate").onsubmit = async (e) => {
    e.preventDefault();
    const word = $("#word"), { status, value } = await call("login", { password: word.value });
    $("#gatebad").textContent = status === 200 ? "" : value.error ?? "The security hub does not answer.";
    if (status === 200) word.value = "";
    if (status === 200) ask();
    else word.select();
  };
  $("#signout").onclick = () => act("logout", {});
  $("#scan").onclick = async (e) => {
    e.target.disabled = true;
    await act("scan", {});
    setTimeout(() => { e.target.disabled = false; }, 5000);
  };
  $("#fstate").onclick = (e) => { const s = e.target.dataset?.state; if (s) { Object.assign(pick, { state: s, source: "", more: ORDER, id: null }); draw(); } };
  $("#fsource").onclick = (e) => { const b = e.target.closest("button"); if (b) { Object.assign(pick, { source: b.dataset.source, more: ORDER }); draw(); } };
  $("#findings").onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if ("more" in b.dataset) pick.more += ORDER;
    else if (b.dataset.open) {
      pick.id = pick.id === b.dataset.open ? null : b.dataset.open;
      draw();
      const id = pick.id;
      if (id) {
        const { status, value } = await call(`finding?id=${id}`);
        if (status === 200) details[id] = value;
      }
    } else if (b.dataset.review) {
      const note = $("#fnote").value;
      await act("review", { id: pick.id, state: b.dataset.review, note });
    } else if (b.dataset.ask) {
      const f = state.findings.find((x) => x.id === b.dataset.ask);
      pick.room = "team";
      chat();
      $("#words").value = `About "${f.title}": how bad is this for my lab, and how do I fix it step by step?`;
      $("#words").focus();
      return;
    }
    draw();
  };
  $("#findings").onkeydown = (e) => { if (e.key === "Enter" && e.target.id === "fnote") { e.preventDefault(); const f = state.findings.find((x) => x.id === pick.id); const note = e.target.value; e.target.blur(); act("review", { id: f.id, state: f.state, note }); } };
  $("#alerts").onclick = (e) => { const b = e.target.closest("[data-alert]"); if (b) act("alert", { id: Number(b.dataset.alert), state: b.dataset.to }); };
  $("#discord").onclick = async (e) => { if ("test" in (e.target.dataset ?? {})) { e.target.disabled = true; e.target.textContent = (await act("discord-test", {})) ? "On its way" : "That did not work"; } };
  $("#room").onclick = (e) => { const b = e.target.closest("button"); if (b) { pick.room = b.dataset.room; chat(); $("#msgs").scrollTop = 1e6; } };
  $("#say").onsubmit = async (e) => {
    e.preventDefault();
    const box = $("#words"), text = box.value.trim();
    if (!text) return;
    if (await act("chat", { to: pick.room, text })) box.value = "";
    $("#msgs").scrollTop = 1e6;
  };
  $("#words").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!$("#say button").disabled) $("#say").requestSubmit(); } };
}
