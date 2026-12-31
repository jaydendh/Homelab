// The Setlist tab in full screen: only the city, with this week's tasks beside it. #city is its address,
// so the Back button of a phone closes it too.
import { $, bar, html, fill, get } from "./dom.js";
import { onChange } from "./setlist.js";
import { explore, free, listen, steer, visit, which } from "./town.js";

const root = document.documentElement, small = matchMedia("(max-width: 760px)");
let open = false, inside = false, from = null, low = false, clock = 0, chosen = null;
const held = new Set();
const KEYS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], KeyD: [1, 0], KeyA: [-1, 0], KeyW: [0, 1], KeyS: [0, -1] };

const label = (b) => html`<b>${b.name}</b><span>${b.done} of ${b.total} done</span>`;

function measure() {
  if (!open) return free({ left: 0, bottom: 0 });
  const box = $("#setlist").getBoundingClientRect();
  free(small.matches ? { left: 0, bottom: low ? 0 : Math.round(innerHeight - box.top) } : { left: Math.round(box.right), bottom: 0 });
}

// The week's tasks again, in place of a building's.
function forget() {
  chosen = null;
  $("#building").hidden = $("#over").hidden = true;
  $("#week").hidden = false;
}

// Without an id Setlist is away: then the list is only to look at.
const task = ([done, text, id], busy) => {
  const kind = done ? "task did" : "task", inside = html`<i aria-hidden="true"></i><b>${text}</b>${id && id === busy && html`<small>Saving</small>`}`;
  return id ? html`<li><button class="${kind}" role="checkbox" aria-checked="${done ? "true" : "false"}" data-do="${done ? "reopen" : "finish"}" data-id="${id}" data-title="${text}">${inside}</button></li>` : html`<li class="${kind}">${inside}</li>`;
};

// tasks: null when they can't be read, undefined while they are on their way.
function tell({ b, tasks }, busy = "") {
  const part = (title, all) => all.length > 0 && html`<section class="p"><h2>${title}<small>${all.length}</small></h2><ul>${all.map((t) => task(t, busy))}</ul></section>`;
  const box = $("#building"), focus = box.contains(document.activeElement) ? document.activeElement.dataset.id : "";
  const done = tasks ? tasks.filter((t) => t[0]).length : b.done, total = tasks?.length ?? b.total;
  fill(box, html`<section class="p"><button class="btn q" id="allcity">Back to this week</button><h2>${b.name}</h2><p class="sub">${b.area}, ${done} of ${total} done</p>${bar("Done", (100 * done) / total)}</section>
${tasks ? [part("To do", tasks.filter((t) => !t[0])), part("Done", tasks.filter((t) => t[0]))] : html`<section class="p"><p class="sub">${tasks === null ? "The tasks can't be read right now. Click the building again in a minute." : "Reading the tasks"}</p></section>`}`);
  if (focus) box.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true }); // the row moved to the other list
}

async function read(it) {
  const answer = await get(`/api/building?${new URLSearchParams({ area: it.b.area, name: it.b.name, n: it.n })}`);
  if (chosen !== it) return; // I have clicked on by then
  it.tasks = answer?.tasks ?? null;
  tell(it);
}

function look(b) {
  const it = chosen = { b, n: which(b) };
  visit(b.id);
  lower(false); // on a phone the sheet may be folded away
  tell(it);
  $("#week").hidden = $("#over").hidden = true;
  $("#building").hidden = false;
  $("#setlist").scrollTop = 0;
  measure();
  read(it);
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
  $("#building").addEventListener("click", (e) => {
    if (!e.target.closest("#allcity")) return;
    forget();
    visit(null);
    $("#setlist").scrollTop = 0;
    $("#cityclose").focus({ preventScroll: true }); // its own button is gone
  });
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
  onChange((busy) => { if (chosen) busy ? tell(chosen, busy) : read(chosen); });
  listen({
    state: hint,
    pick(b) {
      if (open) look(b);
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
