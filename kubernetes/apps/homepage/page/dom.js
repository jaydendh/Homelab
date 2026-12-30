// Small helpers. Text from outside only gets onto the page through `html` (which escapes) or textContent.
export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => [...document.querySelectorAll(selector)];
export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const CODES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => CODES[c]);

// A template that escapes every value, except what another `html` made (and lists of those).
class Safe {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}
const put = (value) => (Array.isArray(value) ? value.map(put).join("") : value instanceof Safe ? value.text : value === false || value == null ? "" : esc(value));
export const html = (parts, ...values) => new Safe(parts.reduce((all, part, i) => all + put(values[i - 1]) + part));

// Writes only what changed, so that focus and hover stay where they are.
export function fill(node, content) {
  const text = String(content);
  if (node.filled === text) return;
  node.filled = text;
  node.innerHTML = text;
}

export const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export function moment(ms) {
  const d = new Date(ms), days = (Date.now() - d) / 864e5;
  if (d.toDateString() === new Date().toDateString()) return time(ms);
  return Math.abs(days) < 6 ? `${d.toLocaleDateString([], { weekday: "short" })} ${time(ms)}` : d.toLocaleDateString([], { month: "short", day: "numeric" });
}
export function ago(seconds) {
  if (seconds < 90) return "a minute";
  if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)} hours`;
  return `${Math.round(seconds / 86400)} days`;
}
export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// The JSON behind an address of this page's own program, or null.
export async function get(path) {
  try {
    const answer = await fetch(path, { signal: AbortSignal.timeout(12000), cache: "no-store" });
    return answer.ok ? await answer.json() : null;
  } catch {
    return null;
  }
}

// Pieces that Overview and Dashboard share.
export const bar = (name, value) => html`<div class="bar"><span>${name}</span><i><i style="width:${value ?? 0}%"></i></i><b>${value == null ? "–" : Math.round(value) + "%"}</b></div>`;
export const row = (title, side, below) => html`<li class="row"><div><b>${title}</b>${below && html`<small>${below}</small>`}</div><small>${side}</small></li>`;

// A tab with an answer of its own: asked when it opens, and again every so often while it is looked at.
export function tab(id, every, draw) {
  let on = false, at = 0, busy = false;
  const ask = async () => {
    if (busy) return;
    busy = true;
    const answer = await get(`/api/tabs/${id}`);
    busy = false;
    at = Date.now();
    if (answer) draw(answer);
    else if (on) $("#stale").textContent = "This page's program does not answer";
  };
  setInterval(() => { if (on && !document.hidden && Date.now() - at >= every) ask(); }, 1000);
  return (visible) => {
    on = visible;
    if (on) { draw(null); if (Date.now() - at >= 3000) ask(); }
  };
}
