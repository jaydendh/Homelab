// The AI tab: the graphics card, the local models, and who uses them.
import { bytes, chart, COLOURS, degrees, percent } from "./charts.js";
import { $, $$, ago, fill, get, html, plural, row, tab } from "./dom.js";

const [BLUE, ORANGE, AQUA, YELLOW] = COLOURS;
const watts = (v) => `${Math.round(v)} W`;
const colour = (name) => ({ "Language models": BLUE, Jellyfin: ORANGE })[name] ?? AQUA;
let range = "1h", graphs = null, asked = 0, run = 0, now = null;

function draw(d) {
  now = d ?? now;
  const box = $("#brain");
  if (!now) return fill(box, html`<section class="p"><p class="sub">Asking the AI server</p></section>`);
  const { local: a, gpu: g } = now, loaded = a?.loaded, speed = (x) => (x.writing > 0 ? x.wrote / x.writing : null);
  const all = (a?.agents ?? []).reduce((s, x) => ({ wrote: s.wrote + x.wrote, writing: s.writing + x.writing, asks: s.asks + x.asks, seconds: s.seconds + x.seconds }), { wrote: 0, writing: 0, asks: 0, seconds: 0 });
  const free = g ? g.total - g.used : null;
  // the model's time until it leaves the card
  const leaves = (m) => { const s = (Date.parse(m.until) / 1000) - now.now; return s > 0 && s < 86400 ? `Leaves the card after ${ago(s)} without work` : "Stays on the card"; };
  const inUse = a?.busy?.length ? `${a.busy.join(" and ")} ${a.busy.length === 1 ? "is" : "are"} using it now` : "No agent is using it now";
  fill($("#aihead"), html`${a?.problem || (!a ? "The security hub does not answer" : !a.key ? "" : inUse)}`);
  fill(box, html`<div class="grid">
<section class="p w12"><h2>Graphics card<small>RTX 3090</small></h2>${g ? html`<div class="nums"><div><b>${percent(g.busy ?? 0)}</b><span>busy</span></div><div><b>${bytes(free)}</b><span>memory free</span></div><div><b>${g.temperature == null ? "–" : degrees(g.temperature)}</b><span>${g.temperature >= 83 ? "hot" : "temperature"}</span></div><div><b>${g.power == null ? "–" : watts(g.power)}</b><span>${g.limit ? `of ${watts(g.limit)} at most` : "power"}</span></div></div>
<div class="fits" role="img" aria-label="Memory of the card: ${g.who.map((w) => `${w.name} ${bytes(w.used)}`).join(", ")}, ${bytes(free)} free">${g.who.map((w) => html`<i style="width:${(w.used / g.total) * 100}%;background:${colour(w.name)}"></i>`)}</div>
<ul class="keys">${g.who.map((w) => html`<li><i style="background:${colour(w.name)}"></i>${w.name} ${bytes(w.used)}</li>`)}<li><i></i>Free ${bytes(free)}</li></ul>` : html`<p class="sub">megatron does not send the card's numbers yet. It needs a small script, and the steps are in proxmox/gpu/README.md.</p>`}</section>
<section class="p w6"><h2>On the card now</h2>${loaded ? (loaded.length ? html`<ul>${loaded.map((m) => row(m.name, bytes(m.card ?? 0), `${m.size && m.card < m.size * 0.98 ? "Partly in slow memory, so it answers slowly. " : ""}${leaves(m)}`))}</ul>` : html`<p class="sub">No model is loaded. The next question loads one first, which takes a moment.</p>`) : html`<p class="sub">${!a ? "Not known, because the security hub does not answer." : !a.key ? "The security hub has no key for the local AI yet." : a.installed ? "Only an administrator's key may ask this. The security hub has a normal one." : "The AI server does not answer."}</p>`}</section>
<section class="p w6"><h2>The agents, last 24 hours</h2><div class="nums"><div><b>${all.asks.toLocaleString()}</b><span>questions</span></div><div><b>${speed(all) ? Math.round(speed(all)) : "–"}</b><span>words or parts a second</span></div><div><b>${all.seconds ? ago(all.seconds).replace("a minute", "1 min").replace("minutes", "min") : "–"}</b><span>of work</span></div></div></section></div>`);
  fill($("#brain2"), html`<div class="grid">
<section class="p w6"><h2>Who used it, last 24 hours</h2>${a?.agents?.length ? html`<ul>${a.agents.map((x) => row(x.who, `${ago(x.seconds)} of work`, `${plural(x.asks, "question")}${speed(x) ? `, ${Math.round(speed(x))} parts a second` : ""}`))}</ul>` : html`<p class="sub">No agent has asked anything yet.</p>`}<p class="sub more">Only my security agents are counted. My own chats are not.</p></section>
<section class="p w6"><h2>Models on the server<small>${a?.installed?.length || ""}</small></h2>${a?.installed?.length ? html`<ul>${a.installed.map((m) => row(m.name, bytes(m.size ?? 0), [m.parts, m.packed, m.agents ? "used by the security agents" : ""].filter(Boolean).join(", ")))}</ul>` : html`<p class="sub">Not known yet.</p>`}</section></div>`);
  $("#gpus").hidden = !g;
  plots();
  if (g && Date.now() - asked > 30000) ask();
}

function plots() {
  const d = graphs;
  if (!d || $("#ai").hidden) return;
  chart($("#gbusy"), { data: d, series: [{ name: "Models and pictures", colour: BLUE, values: d.busy }, { name: "Video for Jellyfin", colour: ORANGE, values: d.encoder }].filter((s) => s.values), format: percent, top: 100, label: "How busy the card is" });
  chart($("#gmem"), { kind: "stack", data: d, series: d.who.map((w) => ({ name: w.name, colour: colour(w.name), values: w.values })), format: bytes, floor: 24e9, label: "Memory of the card" });
  chart($("#gtemp"), { data: d, series: d.temperature ? [{ name: "Card", colour: YELLOW, values: d.temperature }] : [], format: degrees, floor: 60, label: "Temperature" });
  chart($("#gpow"), { data: d, series: d.power ? [{ name: "Card", colour: AQUA, values: d.power }] : [], format: watts, floor: 100, label: "Power" });
}

async function ask() {
  const mine = ++run;
  asked = Date.now();
  const answer = await get(`/api/graphs/gpu?range=${range}`);
  if (mine === run && answer) { graphs = answer; plots(); }
}

export const ai = tab("ai", 10000, draw);
export function startAi() {
  $("#gpus").onclick = (e) => {
    const b = e.target.closest("[data-span]");
    if (!b) return;
    range = b.dataset.span;
    for (const x of $$("[data-span]")) x.setAttribute("aria-pressed", x === b);
    ask();
  };
  new ResizeObserver(plots).observe($("#gpus"));
}
