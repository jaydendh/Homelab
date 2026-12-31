// The picture behind the Setlist tab: Setlist's own city, with a building for each part of my roadmap.
// The city itself is packed in the Setlist repository (city/README.md). Until it runs, and where it can't, the still picture shows.
import { moves } from "./sky.js";

let canvas, starting, made = null, on = false, dead = false, resting = false, full = false, key = "", list = null, room = { left: 0, bottom: 0 };
let events = { pick() {}, hover() {}, state() {} };

// The status changes every 15 seconds, the roadmap rarely.
export function buildings(roadmap) {
  if (!roadmap?.buildings) return;
  const now = JSON.stringify(roadmap.buildings);
  if (now === key) return;
  key = now;
  list = roadmap.buildings.map(([area, name, done, total]) => ({ area, name, done, total }));
  if (made) made.show(list);
  else if (on) begin();
}

// The still picture again, until the full screen asks for the real city.
function rest() {
  if (full) return;
  resting = true;
  made?.pause(true);
  canvas?.classList.remove("on");
}

function broken() {
  dead = true;
  made?.pause(true);
  canvas?.classList.remove("on");
  events.state("none");
}

// A computer without a real graphics card says no here.
function able() {
  const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return !!gl;
}

async function begin() {
  if (starting || dead || !list) return;
  // Only a picture behind the tasks: not worth it with less motion asked for, or without a graphics card.
  if (!full && (resting || !moves() || !able())) return void (resting = true);
  starting = true;
  try {
    const { start } = await import("/city/city.js");
    canvas = document.createElement("canvas");
    canvas.addEventListener("webglcontextlost", broken);
    document.querySelector("#scene > div").after(canvas);
    made = await start(canvas, { tooSlow: rest, pick: (b) => events.pick(b), hover: (b, x, y) => events.hover(b, x, y) });
    made.show(list);
    made.free(room);
    made.roam(full);
  } catch (e) {
    console.warn("The city stays a still picture.", e.message);
    return broken();
  }
  // the buildings have grown by then
  setTimeout(() => { if (on && !dead && !resting) { canvas.classList.add("on"); events.state("ready"); } }, 1700);
  if (!on) made.pause(true);
}

/** Shows or hides the city. */
export function town(show) {
  if (show === on) return;
  on = show;
  if (dead || resting) return;
  if (!made) return void (on && begin());
  made.pause(!on);
  canvas.classList.toggle("on", on);
}

/** The full screen: always the real city if the browser can show it at all, to move around in. */
export function explore(show) {
  full = show;
  made?.roam(show);
  if (!show) {
    made?.steer(0, 0);
    if (!moves()) rest();
    return;
  }
  if (dead) return events.state("none");
  events.state(made ? "ready" : "loading");
  const woke = resting;
  resting = false;
  if (!made) return void begin();
  if (woke) made.pause(false);
  canvas.classList.add("on");
}

/** Keeps moving while a key is held down. */
export const steer = (right, ahead) => made?.steer(right, ahead);

/** The same names can stand twice in the roadmap: which of them a building is. */
export const which = (b) => Math.max(0, list.filter((x) => x.area === b.area && x.name === b.name).findIndex((x) => x.done === b.done && x.total === b.total));

/** Who hears about clicks on buildings and the mouse over them. */
export const listen = (to) => { events = to; };

/** The part of the window that no panel covers: the city moves into it. */
export function free(space) {
  room = space;
  made?.free(space);
}

/** Goes to a building, or with null back to the whole city. */
export const visit = (id) => made?.focus(id);
