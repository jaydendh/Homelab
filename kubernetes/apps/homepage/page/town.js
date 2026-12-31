// The picture behind the Setlist tab: Setlist's own city, with a building for each part of my roadmap.
// The city itself is packed in the Setlist repository (city/README.md). Until it runs, and where it can't, the still picture shows.
import { moves } from "./sky.js";

let canvas, starting, made = null, on = false, dead = false, key = "", list = null, room = { left: 0, bottom: 0 };
let events = { pick() {}, hover() {} };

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

function stop() {
  dead = true;
  made?.pause(true);
  canvas?.classList.remove("on");
}

// A computer without a real graphics card says no here.
function able() {
  const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return !!gl;
}

async function begin() {
  if (starting || dead || !list || !moves()) return;
  starting = true;
  if (!able()) return stop();
  try {
    const { start } = await import("/city/city.js");
    canvas = document.createElement("canvas");
    canvas.addEventListener("webglcontextlost", stop);
    document.querySelector("#scene > div").after(canvas);
    made = await start(canvas, { tooSlow: stop, pick: (b) => events.pick(b), hover: (b, x, y) => events.hover(b, x, y) });
    made.show(list);
    made.free(room);
  } catch (e) {
    console.warn("The city stays a still picture.", e.message);
    return stop();
  }
  // the buildings have grown by then
  setTimeout(() => { if (on && !dead) canvas.classList.add("on"); }, 1700);
  if (!on) made.pause(true);
}

/** Shows or hides the city. */
export function town(show) {
  if (show === on) return;
  on = show;
  if (dead) return;
  if (!made) return void (on && begin());
  made.pause(!on);
  canvas.classList.toggle("on", on);
}

/** Who hears about clicks on buildings and the mouse over them. */
export const listen = (to) => { events = to; };

/** The part of the window that no panel covers: the city moves into it. */
export function free(space) {
  room = space;
  made?.free(space);
}

/** Goes to a building, or with null back to the whole city. */
export const visit = (id) => made?.focus(id);
