// The Setlist tab in full screen: only the city, with this week's tasks beside it. #city is its address,
// so the Back button of a phone closes it too.
import { $, html, fill } from "./dom.js";
import { explore, free, listen, steer, visit } from "./town.js";

const root = document.documentElement, small = matchMedia("(max-width: 760px)");
let open = false, inside = false, from = null, low = false, clock = 0;
const held = new Set();
const KEYS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], KeyD: [1, 0], KeyA: [-1, 0], KeyW: [0, 1], KeyS: [0, -1] };

const label = (b) => html`<b>${b.name}</b><span>${b.done} of ${b.total} done</span>`;

function measure() {
  if (!open) return free({ left: 0, bottom: 0 });
  const box = $("#setlist").getBoundingClientRect();
  free(small.matches ? { left: 0, bottom: low ? 0 : Math.round(innerHeight - box.top) } : { left: Math.round(box.right), bottom: 0 });
}

function forget() {
  $("#spot").hidden = $("#over").hidden = true;
}

// One line about how to move, for a while. What stays: that it is loading, or that there is no 3D here.
function hint(state) {
  const box = $("#cityhint"), touch = matchMedia("(pointer: coarse)").matches;
  clearTimeout(clock);
  box.hidden = !open;
  box.textContent = state === "loading" ? "Loading the city" : state === "none" ? "This browser can't show the 3D city, so this is a picture."
    : touch ? "Drag to move, two fingers to turn and zoom. Tap a building." : "Drag to move, right-drag to turn, scroll to zoom. Click a building.";
  if (state === "ready") clock = setTimeout(() => { box.hidden = true; }, 9000);
}

function go() {
  let x = 0, y = 0;
  for (const k of held) { x += KEYS[k][0]; y += KEYS[k][1]; }
  steer(Math.sign(x), Math.sign(y));
}

function lower(on) {
  low = on;
  root.classList.toggle("citylow", on);
  $("#cityfold").setAttribute("aria-expanded", String(!on));
  $("#cityfold").textContent = on ? "Show tasks" : "Hide tasks";
}

/** Called for every address. show: whether it is the full screen's. */
export function city(show) {
  if (show === open) return;
  open = show;
  root.classList.toggle("cityview", show);
  for (const part of [".tabs", "#setlist header"]) $(part).inert = show;
  $("#citybar").hidden = !show;
  forget();
  lower(false);
  if (!show) visit(null);
  $("#setlist").scrollTop = 0;
  measure();
  held.clear();
  $("#cityhint").hidden = true;
  explore(show);
  if (show) $("#cityclose").focus({ preventScroll: true });
  else if (!$("#setlist").hidden) (from?.isConnected ? from : $("#cityopen")).focus({ preventScroll: true });
  if (!show) inside = false;
}

function enter(at) {
  from = at;
  inside = true;
  location.hash = "#city";
}

// Back in the browser's history if we came from the tab, so that Back does not open the city again.
function leave() {
  if (inside) history.back();
  else location.replace("#setlist");
}

export function startCity() {
  $("#cityopen").addEventListener("click", (e) => enter(e.currentTarget));
  $("#cityclose").addEventListener("click", leave);
  $("#cityfold").addEventListener("click", () => { lower(!low); measure(); });
  $("#spot").addEventListener("click", () => { forget(); visit(null); });
  addEventListener("keydown", (e) => { if (open && e.key === "Escape" && !e.defaultPrevented) leave(); });
  // Arrow keys and WASD move, unless something in the list of tasks has the keyboard.
  addEventListener("keydown", (e) => {
    if (!open || !KEYS[e.code] || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("#setlist, input")) return;
    e.preventDefault();
    held.add(e.code);
    go();
  });
  addEventListener("keyup", (e) => { if (held.delete(e.code)) go(); });
  addEventListener("blur", () => { if (held.size) { held.clear(); go(); } });
  addEventListener("resize", () => { if (open) measure(); });
  // A click on the picture itself, not on what lies over it, and not the end of marking some text.
  document.addEventListener("click", (e) => {
    if (open || $("#setlist").hidden || e.defaultPrevented || !getSelection().isCollapsed) return;
    if (!e.target.isConnected || e.target.closest(".p, .tabs, #weeknote, a, button, input, dialog")) return;
    enter($("#cityopen"));
  });
  listen({
    state: hint,
    pick(b) {
      if (!open) return;
      visit(b.id);
      $("#over").hidden = true;
      fill($("#spot"), html`${label(b)}<small>Whole city</small>`);
      $("#spot").hidden = false;
    },
    hover(b, x, y) {
      const over = $("#over");
      over.hidden = !open || !b;
      if (over.hidden) return;
      fill(over, label(b));
      over.style.translate = `${Math.min(x + 14, innerWidth - 270)}px ${Math.max(8, y - 60)}px`;
    },
  });
}
