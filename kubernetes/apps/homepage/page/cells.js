// Two pictures made of cells: the heat of every processor core over time, and the map of all pods.
import { bytes, cores, follow, join, latest, percent, tip } from "./charts.js";
import { fill, html, moment, plural } from "./dom.js";

// One hue from "nearly nothing" (close to the panel) to "a lot" (bright).
export const HEAT = ["#17202c", "#0e3d7e", "#0f4a96", "#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#519ced", "#6aabf1", "#84b9f3", "#9dc8f7", "#b6d5f8", "#cce3fd"];
export const heat = (share) => HEAT[Math.round(Math.max(0, Math.min(1, share)) * (HEAT.length - 1))];
const scale = (from, to) => html`<p class="scale"><span>${from}</span><i style="background:linear-gradient(90deg,${HEAT.join(",")})"></i><span>${to}</span></p>`;

// ---- cores ----

export function coreMap(node, data, list) {
  if (!list.length) return fill(node, html`<p class="sub">No numbers for this time</p>`);
  if (!node.querySelector("canvas")) fill(node, html`<div class="plot heat" tabindex="0" role="img"><canvas></canvas><i class="rod" hidden></i><div class="tip" hidden></div></div><div class="corelist"></div>${scale("0%", "100% busy")}`);
  const [area, now] = node.children, [canvas, rod, box] = area.children, W = area.clientWidth, left = 58;
  if (!W) return;
  const n = list[0].values.length, row = Math.max(12, Math.min(34, Math.floor(168 / list.length))), H = row * list.length, wide = W - left - 6, dense = Math.min(2, devicePixelRatio || 1);
  area.style.height = `${H}px`;
  canvas.width = W * dense;
  canvas.height = H * dense;
  const g = canvas.getContext("2d");
  g.scale(dense, dense);
  g.font = "500 12px Urbanist, sans-serif";
  g.textAlign = "right";
  g.textBaseline = "middle";
  const cell = wide / n, gap = cell > 5 ? 1 : 0;
  list.forEach((c, k) => {
    g.fillStyle = "#a9a9ae";
    g.fillText(`cpu ${c.name}`, left - 10, k * row + row / 2);
    c.values.forEach((v, i) => {
      if (v == null) return;
      g.fillStyle = heat(v / 100);
      g.fillRect(left + i * cell, k * row + 1, cell - gap + (gap ? 0 : 0.4), row - 2);
    });
  });
  const say = (v) => (v == null ? "–" : percent(v));
  area.setAttribute("aria-label", `Load of every core. Now ${list.map((c) => `cpu ${c.name} ${say(latest(c.values))}`).join(", ")}`);
  const mark = (t) => {
    const i = t == null ? -1 : Math.round((t - data.start) / data.step), on = i >= 0 && i < n;
    rod.hidden = !on;
    rod.style.left = `${left + (i + 0.5) * cell}px`;
    fill(now, html`${list.map((c) => { const v = on ? c.values[i] : latest(c.values); return html`<span><i style="background:${v == null ? "none" : heat(v / 100)}"></i>${c.name}<b>${say(v)}</b></span>`; })}`);
  };
  mark(null);
  join(node, mark);
  follow(area, data, () => ({ left, width: wide }), (i) => tip(box, i == null ? 0 : left + (i + 0.5) * cell, W, i == null ? null : html`<b>${moment((data.start + i * data.step) * 1000)}</b>${list.map((c) => html`<p><i style="background:${c.values[i] == null ? "none" : heat(c.values[i] / 100)}"></i>cpu ${c.name}<b>${say(c.values[i])}</b></p>`)}`));
}

// ---- pods ----

export const ill = (p) => !p.ready || !["Running", "Succeeded"].includes(p.phase);
const SAY = { memory: (v) => bytes(v), cpu: (v) => `${cores(v)} cores`, restarts: (v) => plural(v, "restart") };

/* A honeycomb for each machine, one cell for each pod. The shade follows the root of the value,
   so that small pods can still be told apart beside a very large one. */
export function podMap(node, pods, by, chosen, choose) {
  const W = node.clientWidth;
  if (!W) return;
  const machines = [...new Set(pods.map((p) => p.node))].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b));
  const most = pods.reduce((m, p) => Math.max(m, p[by] ?? 0), by === "restarts" ? 1 : 0) || 1;
  const across = W > 620 ? Math.min(3, machines.length) : 1, r = W > 1000 ? 27 : 22, dx = r * Math.sqrt(3), dy = r * 1.5;
  const fit = Math.max(3, Math.floor(((W - (across - 1) * 26) / across - dx / 2) / dx));
  const hex = (x, y, q) => Array.from({ length: 6 }, (_, k) => `${(x + q * Math.sin((k * Math.PI) / 3)).toFixed(1)},${(y - q * Math.cos((k * Math.PI) / 3)).toFixed(1)}`).join(" ");
  fill(node, html`<div class="combs" style="grid-template-columns:repeat(${across},minmax(0,1fr))">${machines.map((m) => {
    const mine = pods.filter((p) => p.node === m), rows = Math.ceil(mine.length / fit), high = rows * dy + r * 0.5 + 6, wide = (fit + 0.5) * dx + 4;
    return html`<div><h3>${m || "Waiting for a machine"}<span>${plural(mine.length, "pod")}</span></h3><svg width="${wide.toFixed(0)}" height="${high.toFixed(0)}">${mine.map((p, i) => {
      const line = Math.floor(i / fit), x = ((i % fit) + (line % 2 ? 1 : 0.5)) * dx + 2, y = line * dy + r + 3, bad = ill(p), key = `${p.namespace}/${p.pod}`;
      return html`<g class="atom${bad ? " ill" : ""}" role="button" tabindex="0" data-key="${key}" aria-pressed="${String(key === chosen)}" aria-label="${p.pod}, ${p.namespace}, ${p[by] == null ? "not measured" : SAY[by](p[by])}${bad ? ", has a problem" : ""}"><polygon points="${hex(x, y, r - 1.5)}" fill="${p[by] == null ? "#2a2a2c" : heat(Math.sqrt(p[by] / most))}"/>${bad && html`<g class="flag"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8"/><path d="M${x.toFixed(1)} ${(y - 4.5).toFixed(1)}v5M${x.toFixed(1)} ${(y + 2.6).toFixed(1)}v1.8"/></g>`}</g>`;
    })}</svg></div>`;
  })}</div><div class="under">${scale("0", SAY[by](most))}<p class="key"><i class="ill"></i>Has a problem</p></div><div class="tip" hidden></div>`);

  const box = node.lastElementChild, find = (e) => { const g = e.target.closest?.(".atom"); return g && [g, pods.find((p) => `${p.namespace}/${p.pod}` === g.dataset.key)]; };
  const show = (e) => {
    const [g, p] = find(e) ?? [];
    if (!p) return void (box.hidden = true);
    const o = node.getBoundingClientRect(), c = g.getBoundingClientRect();
    tip(box, c.left + c.width / 2 - o.left + 8, W, html`<b>${p.pod}</b><p>Namespace<b>${p.namespace}</b></p><p>Memory<b>${p.memory == null ? "–" : SAY.memory(p.memory)}</b></p><p>Processor<b>${p.cpu == null ? "–" : SAY.cpu(p.cpu)}</b></p><p>Restarts<b>${p.restarts}</b></p>${ill(p) && html`<p>State<b>${p.phase === "Running" ? "Not ready" : p.phase}</b></p>`}`);
    box.style.top = `${c.bottom - o.top + 8}px`;
  };
  node.onpointerover = node.onfocusin = show;
  node.onpointerleave = node.onfocusout = () => (box.hidden = true);
  node.onclick = (e) => { const [, p] = find(e) ?? []; if (p) choose(p); };
  node.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { const [, p] = find(e) ?? []; if (p) { e.preventDefault(); choose(p); } } };
}
