// The page: tabs, Overview and services. What it shows comes from /api/status; dashboard.js asks for the graphs.
import { dashboard, startDashboard } from "./dashboard.js";
import { $, $$, ago, bar, fill, get, html, moment, plural, row } from "./dom.js";
import { startOffice } from "./office.js";
import { ai, startAi } from "./ai.js";
import { media as mediaTab, mediaApps, startMedia } from "./media.js";
import { startUpdates, updates } from "./updates.js";
import { security, startSecurity } from "./security.js";
import { setlist, startSetlist, week } from "./setlist.js";
import { city, startCity } from "./city.js";
import { moves, rest, sky } from "./sky.js";
import { buildings, town } from "./town.js";

const EVERY = 15000;
let status = null, asked = false;

const round = (n) => (n == null ? "–" : Math.round(n));
const service = (id) => status?.groups.flatMap((g) => g.services).find((s) => s.id === id);
const inPlace = (place) => status?.machines.filter((m) => m.place === place) ?? [];

// ---- what needs a look ----

function issues() {
  if (!status) return asked ? [{ name: "This page's program", title: "This page's program does not answer", text: "The numbers here are old or missing." }] : [];
  const out = [], c = status.cluster;
  for (const s of status.groups.flatMap((g) => g.services)) if (s.up === false) {
    out.push({ name: s.name, title: `${s.name} is down`, text: s.since ? `No answer for ${ago(status.now - s.since)}.` : "The pod is not ready." });
  }
  if (!c) return service("prometheus")?.up === null ? out : [...out, { name: "the numbers", title: "No numbers from Prometheus", text: "Load, pods and alerts are not known right now." }];
  if (c.nodes_ready < c.nodes) out.push({ name: "a node", title: `${plural(c.nodes - c.nodes_ready, "node")} not ready`, text: `${round(c.nodes_ready)} of ${round(c.nodes)} are ready.` });
  if (c.trouble.length) out.push({ name: "a pod", title: `${plural(c.trouble.length, "pod has", "pods have")} a problem`, text: names(c.trouble.map((t) => t.split("/")[1])) });
  const firing = c.alerts.reduce((n, a) => n + a.count, 0);
  if (firing) out.push({ name: "an alert", title: `${plural(firing, "alert")} firing`, text: names(c.alerts.map((a) => a.name)) });
  return out;
}
const names = (list) => list.slice(0, 3).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");

const ICON = html`<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="10" fill="#ff7a6b"/><path d="M11 5v7M11 15v2" stroke="#141517" stroke-width="2.6"/></svg>`;
const health = (c) => [[c ? `${round(c.nodes_ready)}/${round(c.nodes)}` : "–", "nodes ready"], [round(c?.pods), "pods running"], [c ? c.trouble.length : "–", "pods with a problem"], [c ? c.alerts.reduce((n, a) => n + a.count, 0) : "–", "alerts firing"]]
  .map(([n, t]) => html`<div><b>${n}</b><span>${t}</span></div>`);

// ---- Overview ----

const mark = (node, up, words = {}) => {
  node.textContent = up === true ? words.up ?? "Up" : up === false ? words.down ?? "Down" : words.none ?? "Not measured";
  node.className = up === true ? "" : up === false ? "bad" : "soft";
};
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

function overview() {
  const found = issues(), c = status?.cluster;
  const head = !asked ? "Asking the lab" : !found.length ? (c ? "Overview" : "Asking the lab") : found.length === 1 ? `${found[0].name[0].toUpperCase()}${found[0].name.slice(1)} ${found[0].name.startsWith("the numbers") ? "need" : "needs"} a look` : `${found.length} things need a look`;
  $("#headline").textContent = head;
  $("#headline").classList.toggle("long", head.length > 14);
  document.title = found.length ? `(${found.length}) Homelab` : "Homelab";
  fill($("#issues"), html`${found.slice(0, 4).map((i) => html`<div class="issue">${ICON}<div><b>${i.title}</b><p>${i.text}</p></div></div>`)}${found.length > 4 && html`<p class="sub">And ${found.length - 4} more</p>`}${!found.length && html`<p class="sub">${asked ? "Nothing right now." : "Asking the lab."}</p>`}`);
  fill($("#health1"), html`${health(c)}`);
  if (!status) return;

  const fw = service("opnsense");
  mark($("#fw"), fw.up, { none: fw.checked ? "Asking" : "Not checked" });
  const place = (id, up, words) => {
    const box = $(id), loads = inPlace({ "#k3s": "k3s", "#vps": "vps", "#pve": "proxmox" }[id]).map((m) => m.load).filter(Boolean);
    mark(box.querySelector("h2 span"), up, words);
    const value = (k) => mean(loads.map((l) => l[k]).filter((v) => v != null));
    fill(box.querySelector(".bars"), loads.length ? html`${bar("CPU", value("cpu"))}${bar("Memory", value("memory"))}` : html`<p class="sub">No numbers yet</p>`);
    return loads.length > 0;
  };
  place("#k3s", c ? c.nodes_ready >= c.nodes : null, { down: c && `${round(c.nodes_ready)} of ${round(c.nodes)} nodes` });
  place("#vps", inPlace("vps").some((m) => m.load) || null);
  const guests = [service("proxmox"), service("truenas"), service("jellyfin"), service("ai")];
  place("#pve", service("proxmox").up ?? (inPlace("proxmox").some((m) => m.load) || guests.some((g) => g.up) ? true : null));

  fill($("#changes"), status.changes ? html`${status.changes.slice(0, 3).map((x) => html`<li><a class="row" href="${x.url}"><b>${x.title}</b><small>${moment(Date.parse(x.at))}</small></a></li>`)}` : html`<li class="sub">GitHub has not answered yet</li>`);
  fill($("#playing"), media());
  fill($("#roadmap"), html`${roadmap()}${week(status)}`);
}

function media() {
  const m = status.media;
  if (!m?.keys.length) {
    const apps = status.groups.find((g) => g.name === "Watch and download").services;
    return html`<ul>${apps.map((s) => row(s.name, s.up == null ? "Asking" : s.up ? "Up" : "Down"))}</ul><p class="sub more">What is playing and coming up shows here once the keys are set.</p>`;
  }
  const progress = (x, side) => html`<div class="play"><div class="row"><b>${x.title}</b><small>${side}</small></div><div class="prog"><i style="width:${x.percent ?? 0}%"></i></div></div>`;
  return html`${m.playing.map((x) => progress(x, x.minutes_left == null ? "Playing" : `${x.minutes_left} min left`))}
${m.loading.map((x) => progress(x, `${x.percent}% loaded`))}
${!m.playing.length && !m.loading.length && html`<p class="sub">Nothing is playing or loading</p>`}
${m.soon.length > 0 && html`<h3>Coming up</h3><ul>${m.soon.slice(0, 3).map((s) => row(s.title, new Date(s.at).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })))}</ul>`}
${m.failed.length > 0 && html`<p class="sub more">No answer from ${names(m.failed)}</p>`}`;
}

function roadmap() {
  const r = status.roadmap;
  if (!r) return html`<p class="sub">No numbers from the roadmap program</p>`;
  const most = Math.max(1, ...r.weeks.map((w) => w.finished)), last = r.weeks.length - 1;
  return html`<span class="big">${r.percent}%</span><p class="sub">${r.done} of ${r.total} tasks done</p>
<div class="cols" role="group" aria-label="Tasks finished per week">${r.weeks.map((w, i) => html`<button aria-label="${i === last ? "This week" : plural(last - i, "week") + " ago"}: ${plural(w.finished, "task")}"><span>${w.finished}</span><i style="height:${Math.round((w.finished / most) * 42)}px"></i></button>`)}</div>
<div class="ax"><span>${plural(r.weeks.length, "week")}</span><span>Now</span></div>`;
}

// ---- services ----

function services() {
  if (!status) return;
  const q = $("#q").value.trim().toLowerCase();
  const found = status.groups.map((g) => ({ name: g.name, services: g.services.filter((s) => `${g.name} ${s.name} ${s.about}`.toLowerCase().includes(q)) })).filter((g) => g.services.length);
  const state = (s) => (!s.checked ? html`<span></span>` : s.up == null ? html`<span class="st ask">Asking</span>` : s.up ? html`<span class="st">Up</span>` : html`<span class="st off">Down</span>`);
  fill($(".groups"), html`${found.map((g) => html`<section><h3>${g.name}</h3><ul>${g.services.map((s) => {
    const inside = html`<b>${s.name}</b>${state(s)}<small>${s.about}</small>`;
    return html`<li>${s.url ? html`<a href="${s.url}">${inside}</a>` : html`<div>${inside}</div>`}</li>`;
  })}</ul></section>`)}`);
  $(".serv .none").hidden = found.length > 0;
}

// ---- the picture behind a tab ----

// tab -> picture, and which part of it stays in sight on a narrow screen
const SCENES = { overview: ["saturn", 34], dashboard: ["hull", 24], media: ["eclipse", 66], updates: ["orbit", 36], ai: ["hole", 66], security: ["comet", 26], setlist: ["city", 50], office: ["orbit", 36], trading: ["hull", 24], shorts: ["dawn", 60] };
function scene(page) {
  const box = $("#scene > div"), [name, at] = SCENES[page], old = box.lastElementChild;
  town(name === "city");
  document.documentElement.classList.toggle("incity", name === "city");
  if (old?.dataset.name === name) return;
  rest();
  box.classList.toggle("moves", moves());
  const img = new Image();
  img.dataset.name = name;
  img.alt = "";
  img.style.setProperty("--at", `${at}%`);
  img.onload = () => requestAnimationFrame(() => {
    img.classList.add("on");
    if (img === box.lastElementChild && name !== "city") sky(box, img, name, at, `/scenes/${name}-map.webp`);
    setTimeout(() => { while (box.firstElementChild !== img && img.isConnected) box.firstElementChild.remove(); }, 1200);
  });
  const hour = new Date().getHours();
  img.src = name === "city" ? `/city/${hour > 6 && hour < 18 ? "still-day" : "still-night"}.webp` : `/scenes/${name}.webp`;
  box.append(img);
}
const far = () => document.documentElement.style.setProperty("--far", Math.min(1, scrollY / (innerHeight * 0.55)).toFixed(2));
addEventListener("scroll", far, { passive: true });

// ---- asking, tabs, clock ----

function show() {
  overview();
  services();
  dashboard(status, health(status?.cluster));
  mediaApps(status);
  setlist(status);
  buildings(status?.roadmap);
}

let busy = false, at = 0;
async function ask() {
  if (busy || document.hidden) return;
  busy = true;
  const answer = await get("/api/status");
  busy = false;
  asked = true;
  at = Date.now();
  if (answer) status = answer;
  $("#stale").textContent = answer ? "" : status ? `No answer since ${moment(status.now * 1000)}` : "";
  show();
}
setInterval(() => {
  if (!document.hidden && Date.now() - at >= EVERY) ask();
}, 1000);

$("#q").oninput = services;
$("#q").onkeydown = (e) => { if (e.key === "Enter") $(".groups a")?.click(); };

const tick = () => {
  const d = new Date();
  $("#clock").textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  $("#date").textContent = d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
};
tick();
setInterval(tick, 5000);

function route() {
  const address = location.hash.slice(1), hash = address === "city" ? "setlist" : address, page = ["dashboard", "media", "updates", "ai", "security", "setlist", "office", "trading", "shorts"].includes(hash) ? hash : "overview";
  for (const v of $$(".view")) v.hidden = v.id !== page;
  for (const a of $$(".tabs nav a")) a.hash === `#${page}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  dashboard(status, health(status?.cluster));
  mediaTab(page === "media");
  updates(page === "updates");
  ai(page === "ai");
  security(page === "security");
  scene(page);
  scrollTo(0, 0);
  city(address === "city");
  far();
}
addEventListener("hashchange", route);
startDashboard();
startMedia();
startUpdates();
startAi();
startSecurity();
startSetlist();
startCity();
route();
ask();
startOffice();
