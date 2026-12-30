// The Dashboard's graphs over time. Every graph has the same clock, so pointing at one moment
// in any of them marks that moment in all of them and in the numbers below each graph.
import { fill, html, moment, time } from "./dom.js";

export const COLOURS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"];
export const REST = "#77777d";

const scaled = (units, base) => (v) => {
  let k = 0;
  while (Math.abs(v) >= base && k < units.length - 1) v /= base, k++;
  return `${v === 0 ? 0 : Math.abs(v) < 10 && k > 0 ? v.toFixed(1) : Math.round(v)} ${units[k]}`;
};
export const bytes = scaled(["B", "kB", "MB", "GB", "TB"], 1000);
export const speed = scaled(["B/s", "kB/s", "MB/s", "GB/s"], 1000);
export const percent = (v) => `${v > 0 && v < 9.95 ? v.toFixed(1) : Math.round(v)}%`;
export const cores = (v) => v.toFixed(v > 0 && v < 0.0995 ? 3 : 2);
export const plain = (v) => v.toFixed(2);
export const degrees = (v) => `${Math.round(v)} °C`;

export const known = (line) => (line ?? []).filter((v) => v != null);
export const latest = (line) => known(line?.slice(-3)).at(-1) ?? null;
export const mean = (line) => { const k = known(line); return k.length ? k.reduce((a, b) => a + b, 0) / k.length : null; };
export const peak = (line) => { const k = known(line); return k.length ? k.reduce((a, b) => Math.max(a, b)) : null; };

// Round steps for an axis from 0 to at least `top`.
export function ticks(top, parts = 3) {
  if (!(top > 0)) return [0, 1];
  const raw = top / parts, ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * ten >= raw * 0.999) * ten;
  return Array.from({ length: Math.ceil(top / step - 1e-6) + 1 }, (_, i) => i * step);
}

// Moments for the axis below: full minutes, hours or days on this browser's clock.
export function moments(start, end, most) {
  const step = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 43200, 86400, 172800].find((s) => (end - start) / s <= most) ?? 604800;
  const shift = new Date(end * 1000).getTimezoneOffset() * 60, out = [];
  for (let t = Math.ceil((start - shift) / step) * step + shift; t <= end; t += step) out.push(t);
  return out.map((t) => [t, step >= 86400 ? new Date(t * 1000).toLocaleDateString([], { weekday: "short", day: "numeric" }) : time(t * 1000)]);
}

// ---- one moment for all graphs ----

const all = new Set();
export function point(t) {
  for (const c of all) c.node.isConnected ? c.mark(t) : all.delete(c);
}
export function join(node, mark) {
  for (const c of all) if (c.node === node) all.delete(c);
  all.add({ node, mark });
}

// Follows pointer and arrow keys over a graph; `show(i)` draws step i, or nothing for null.
export function follow(area, data, place, show) {
  const last = Math.round((data.end - data.start) / data.step);
  const go = (i) => {
    area.at = i;
    point(i == null ? null : data.start + i * data.step);
    show(i);
  };
  area.onpointermove = (e) => {
    const { left, width } = place(), x = e.clientX - area.getBoundingClientRect().left - left;
    go(Math.max(0, Math.min(last, Math.round((x / width) * last))), e);
  };
  area.onpointerleave = area.onblur = () => go(null);
  area.onkeydown = (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    go(Math.max(0, Math.min(last, (area.at ?? last + 1) + by)));
  };
}

export function tip(node, x, width, content) {
  node.hidden = content == null;
  if (content == null) return;
  fill(node, content);
  const w = node.offsetWidth;
  node.style.left = `${Math.max(0, x + 14 + w > width ? x - w - 14 : x + 14)}px`;
}

// ---- a graph ----

/* kind "lines", "stack" or "mirror" (first series up, second down, one scale).
   data: {start, end, step}; series: [{name, colour, values}]; top: a fixed height of the scale. */
export function chart(node, { kind = "lines", data, series, format, top = null, floor = 0, label, height = 168 }) {
  series = series.filter((s) => known(s.values).length);
  if (!series.length) return fill(node, html`<p class="sub">No numbers for this time</p>`);
  if (!node.querySelector(".plot")) fill(node, html`<div class="plot" tabindex="0" role="img"><svg aria-hidden="true"></svg><div class="tip" hidden></div></div><table class="legend"></table>`);
  const [area, legend] = node.children, [svg, box] = area.children;
  const W = area.clientWidth, left = 58, bottom = 24, above = 8, H = height, R = W - left - 6;
  if (!W) return;
  area.style.height = `${H}px`;
  const n = Math.round((data.end - data.start) / data.step) + 1, inner = H - bottom - above;
  const x = (i) => left + (i / (n - 1)) * R;

  // where each series lies: [low, high] for every step
  const some = Array.from({ length: n }, (_, i) => series.some((s) => s.values[i] != null));
  const base = new Array(n).fill(0);
  const bands = series.map((s, k) => s.values.map((v, i) => {
    if (kind === "stack") {
      if (!some[i]) return null;
      const from = base[i];
      return [from, base[i] = from + (v ?? 0)];
    }
    return v == null ? null : kind === "mirror" && k === 1 ? [0, -v] : [0, v];
  }));
  const high = Math.max(floor, ...bands.flat().filter(Boolean).map((b) => Math.abs(b[1])));
  const steps = top ? [0, top / 2, top] : ticks(high, kind === "mirror" ? 2 : 3), max = steps.at(-1);
  const y = kind === "mirror" ? (v) => above + inner / 2 - (v / max) * (inner / 2) : (v) => above + inner - (Math.min(v, max) / max) * inner;
  const lines = kind === "mirror" ? [...steps.slice(1).map((v) => -v), ...steps] : steps;
  const cut = (at) => at.toFixed(1);

  const shapes = bands.map((band, k) => {
    let line = "", shape = "", from = null; // a gap in the numbers stays a gap
    for (let i = 0; i <= n; i++) {
      if (i < n && band[i]) { from ??= i; continue; }
      if (from == null) continue;
      const run = band.slice(from, i), start = from;
      const over = run.map((b, j) => `${cut(x(start + j))} ${cut(y(b[1]))}`), under = run.map((b, j) => `${cut(x(start + j))} ${cut(y(b[0]))}`).reverse();
      line += run.length > 1 ? `M${over.join("L")}` : `M${over[0]}h.1`;
      shape += `M${over.join("L")}L${under.join("L")}z`;
      from = null;
    }
    return { line, shape, colour: series[k].colour };
  });
  const id = (node.id || (node.id = `c${Math.random().toString(36).slice(2)}`));
  const fades = kind === "stack" ? "" : html`<defs>${shapes.map((s, k) => html`<linearGradient id="${id}f${k}" x1="0" x2="0" y1="${kind === "mirror" && k ? 1 : 0}" y2="${kind === "mirror" && k ? 0 : 1}"><stop stop-color="${s.colour}" stop-opacity="${series.length > 2 ? 0.12 : 0.38}"/><stop offset="1" stop-color="${s.colour}" stop-opacity="0"/></linearGradient>`)}</defs>`;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  fill(svg, html`${fades}${lines.map((v) => html`<path class="gridline${v === 0 ? " zero" : ""}" d="M${left} ${cut(y(v))}H${left + R}"/><text class="yt" x="${left - 10}" y="${cut(y(v) + 4)}">${format(Math.abs(v))}</text>`)}
${moments(data.start, data.end, Math.max(2, Math.floor(R / 88))).map(([t, words]) => {
    const at = left + ((t - data.start) / (data.end - data.start)) * R;
    return at > left + 24 && at < left + R - 24 && html`<text class="xt" x="${cut(at)}" y="${H - 5}">${words}</text>`;
  })}
${shapes.map((s, k) => (kind === "stack" ? html`<path class="band" fill="${s.colour}" d="${s.shape}"/>` : html`<path fill="url(#${id}f${k})" d="${s.shape}"/>`))}
${shapes.map((s) => html`<path class="line${kind === "stack" ? " edge" : ""}" stroke="${s.colour}" d="${s.line}"/>`)}
<g class="here"></g>`);

  // the numbers below: now (or the moment pointed at), mean and peak
  const total = kind === "stack" && !top && series.length > 1 ? [{ name: "All together", values: base.map((v, i) => (some[i] ? v : null)) }] : [];
  const rows = [...series, ...total], say = (v) => (v == null ? "–" : format(v));
  fill(legend, html`<tr><th scope="col"><span class="hide">Line</span></th><th scope="col" class="when">Now</th><th scope="col">Mean</th><th scope="col">Peak</th></tr>${rows.map((s) => html`<tr><td>${s.colour ? html`<i style="background:${s.colour}"></i>` : html`<i></i>`}<span title="${s.name}">${s.name}</span></td><td>${say(latest(s.values))}</td><td>${say(mean(s.values))}</td><td>${say(peak(s.values))}</td></tr>`)}`);
  area.setAttribute("aria-label", `${label}. ${rows.map((s) => `${s.name}: now ${say(latest(s.values))}, peak ${say(peak(s.values))}`).join(". ")}`);

  const here = svg.querySelector(".here"), head = legend.querySelector(".when"), cells = [...legend.rows].slice(1).map((r) => r.cells[1]);
  const mark = (t) => {
    const i = t == null ? null : Math.round((t - data.start) / data.step), on = i != null && i >= 0 && i < n;
    head.textContent = on ? moment((data.start + i * data.step) * 1000) : "Now";
    rows.forEach((s, k) => (cells[k].textContent = say(on ? s.values[i] : latest(s.values))));
    fill(here, on ? html`<path class="cross" d="M${cut(x(i))} ${above}V${above + inner}"/>${bands.map((b, k) => b[i] && series[k].values[i] != null && html`<circle cx="${cut(x(i))}" cy="${cut(y(b[i][1]))}" r="4.5" fill="${series[k].colour}"/>`)}` : "");
  };
  join(node, mark);
  follow(area, data, () => ({ left, width: R }), (i) => {
    const seen = i == null ? [] : series.map((s) => [s, s.values[i]]).filter(([, v]) => v != null);
    if (kind === "stack") seen.reverse();
    tip(box, i == null ? 0 : x(i), W, i == null ? null : html`<b>${moment((data.start + i * data.step) * 1000)}</b>${seen.length ? seen.map(([s, v]) => html`<p><i style="background:${s.colour}"></i>${s.name}<b>${format(v)}</b></p>`) : html`<p>No numbers</p>`}`);
  });
}

// A small line without axes, for a button.
export function spark(values, colour, W = 120, H = 34) {
  const top = Math.max(10, peak(values) ?? 0);
  let d = "", open = false;
  (values ?? []).forEach((v, i) => {
    if (v == null) return void (open = false);
    d += `${open ? "L" : "M"}${((i / (values.length - 1)) * W).toFixed(1)} ${(H - 2 - (v / top) * (H - 4)).toFixed(1)}`;
    open = true;
  });
  return html`<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="line" stroke="${colour}" d="${d}"/></svg>`;
}
