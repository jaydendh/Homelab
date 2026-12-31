// The Setlist tab in full screen: only the city, with this week's tasks beside it. #city is its address,
// so the Back button of a phone closes it too.
import { $, html, fill } from "./dom.js";
import { free, listen, visit } from "./town.js";

const root = document.documentElement, small = matchMedia("(max-width: 760px)");
let open = false, inside = false, from = null, low = false;

const label = (b) => html`<b>${b.name}</b><span>${b.done} of ${b.total} done</span>`;

function measure() {
  if (!open) return free({ left: 0, bottom: 0 });
  const box = $("#setlist").getBoundingClientRect();
  free(small.matches ? { left: 0, bottom: low ? 0 : Math.round(innerHeight - box.top) } : { left: Math.round(box.right), bottom: 0 });
}

function forget() {
  $("#spot").hidden = $("#over").hidden = true;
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
  addEventListener("resize", () => { if (open) measure(); });
  // A click on the picture itself, not on what lies over it, and not the end of marking some text.
  document.addEventListener("click", (e) => {
    if (open || $("#setlist").hidden || e.defaultPrevented || !getSelection().isCollapsed) return;
    if (!e.target.isConnected || e.target.closest(".p, .tabs, #weeknote, a, button, input, dialog")) return;
    enter($("#cityopen"));
  });
  listen({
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
