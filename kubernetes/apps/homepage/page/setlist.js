// A small Setlist: this week's tasks to tick, and what to take on next. The rest is in Setlist itself.
import { $, bar, fill, html, plural } from "./dom.js";

const date = (iso) => new Date(`${iso}T12:00:00`); // noon, so no time zone moves it to another day
const show = (d) => d.toLocaleDateString([], { month: "short", day: "numeric" });
const DAY = 864e5;

let last = null; // the page's last answer
let mine = null; // the week as Setlist gave it after my click, until the page's own answer is newer
let busy = ""; // the task being changed
let note = null; // { text, undo, bad }
let clock = 0;
let told = () => {};

function when(task, today) {
  if (!task.due) return "";
  const days = Math.round((date(task.due) - date(today)) / DAY);
  return days < 0 ? `Due ${show(date(task.due))}, ${plural(-days, "day")} late` : days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due ${show(date(task.due))}`;
}
const STATUS = { doing: "Started", waiting: "Waiting" };

// A task that is only in the week's own list, in the roadmap's README, belongs to no area.
const area = (t) => (t.area === "README" ? "" : t.area);
const line = (t, today) => {
  const due = t.done ? "" : when(t, today), started = STATUS[t.status], side = started && due ? `${started}, ${due[0].toLowerCase()}${due.slice(1)}` : started || due;
  const inside = html`<i aria-hidden="true"></i><span><b>${t.title}</b><small>${[area(t), t.pinned && !t.done && "Pinned"].filter(Boolean).join(", ")}</small></span><small class="${due.endsWith("late") ? "bad" : ""}">${busy === t.id && t.id ? "Saving" : t.done ? "Done" : side}</small>`;
  const kind = t.done ? "task did" : "task";
  // An older Setlist gives no ids: then the list is only to look at.
  return t.id ? html`<li><button class="${kind}" role="checkbox" aria-checked="${t.done ? "true" : "false"}" data-do="${t.done ? "reopen" : "finish"}" data-id="${t.id}">${inside}</button></li>` : html`<li class="${kind}">${inside}</li>`;
};
const idea = (t) => html`<li class="idea"><div><b>${t.title}</b><small>${[area(t), t.why !== t.area && t.why].filter(Boolean).join(", ")}</small></div><button class="btn q" data-do="take" data-id="${t.id}" aria-label="Add to this week: ${t.title}">${busy === t.id ? "Saving" : "Add"}</button></li>`;

// A small line under the roadmap on the Overview.
export function week(status) {
  const w = mine ?? status?.week;
  if (!w) return "";
  const left = w.tasks.filter((t) => !t.done);
  return html`<a class="nextup" href="#setlist"><b>${left.length ? `${plural(left.length, "task")} left this week` : "This week is done"}</b>${left[0] && html`<small>Next: ${left[0].title}</small>`}</a>`;
}

function draw() {
  const w = mine ?? last?.week, box = $("#week");
  $("#weekdays").textContent = w ? `${show(date(w.monday))} to ${show(new Date(+date(w.monday) + 6 * DAY))}` : "";
  fill($("#weeknote"), note ? html`<p class="${note.bad ? "bad" : ""}">${note.text}</p>${note.undo && html`<button class="btn q" data-do="undo" data-change="${note.undo}">Undo</button>`}` : "");
  if (!w) {
    fill(box, html`<section class="p"><h2>${last.week_ready ? "Setlist does not answer" : "Setlist is not connected yet"}</h2><p class="sub">${last.week_ready ? "I ask again every minute. If this stays, check Setlist and the key's rights in Cloudflare." : "It needs a key that only opens this week's tasks. The homepage's README has the steps."}</p></section>`);
    return;
  }
  const done = w.tasks.filter((t) => t.done), open = w.tasks.filter((t) => !t.done), left = 6 - Math.round((date(w.today) - date(w.monday)) / DAY);
  const pace = !w.tasks.length ? "" : !open.length ? "Everything is done." : done.length >= w.due ? "You are on track." : `${w.due} by tonight would be on track.`;
  const focus = box.contains(document.activeElement) ? document.activeElement.dataset.id : "";
  fill(box, html`<section class="p weektop"><div><span class="big">${done.length}<small> of ${w.tasks.length} done</small></span><p class="sub">${pace} ${left > 0 ? `${plural(left, "day")} left after today.` : "Today is the last day."}</p></div>${bar("Done", w.tasks.length ? (100 * done.length) / w.tasks.length : 0)}<a class="btn on" href="${w.link}">Open Setlist</a></section>
<div class="grid"><section class="p w7"><h2>To do<small>${open.length}</small></h2><ul>${open.map((t) => line(t, w.today))}</ul>${!open.length && html`<p class="sub">${w.tasks.length ? "Nothing left this week." : "Nothing is planned for this week yet."}</p>`}</section>
<div class="w5 weekside"><section class="p"><h2>Done<small>${done.length}</small></h2><ul>${done.map((t) => line(t, w.today))}</ul>${!done.length && html`<p class="sub">Nothing yet.</p>`}</section>
${w.ideas?.length > 0 && html`<section class="p"><h2>Take on next</h2>${w.room > 0 ? html`<ul>${w.ideas.map(idea)}</ul>` : html`<p class="sub">This week is full. Finish a task first.</p>`}</section>`}</div></div>`);
  if (focus) box.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true }); // the row moved to the other list
}

function say(text, more = {}) {
  clearTimeout(clock);
  note = { text, ...more };
  clock = setTimeout(() => { note = null; draw(); }, 10000);
}

/** Who hears that a change begins (with the task's id) and that it is over (with ""). */
export const onChange = (hear) => { told = hear; };

async function change(button) {
  if (busy) return;
  const { do: what, id, title, change: undo } = button.dataset, task = [...((mine ?? last.week).tasks), ...((mine ?? last.week).ideas ?? [])].find((t) => t.id === id);
  busy = id ?? "undo";
  draw();
  told(busy);
  let status = 0;
  try {
    const answer = await fetch("/api/week", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(what === "undo" ? { do: what, change: +undo } : { do: what, id }), signal: AbortSignal.timeout(30000) });
    status = answer.status;
    if (answer.ok) {
      mine = await answer.json();
      say(what === "undo" ? "Undone" : `${{ finish: "Finished", reopen: "Open again", take: "Added to this week" }[what]}: ${task?.title ?? title ?? ""}`, { undo: mine.change });
    }
  } catch { status = 0; }
  if (status !== 200) say(status === 409 ? "Setlist did not do that. The list may have changed: it is read again within a minute." : "Setlist does not answer. Check the list before you try again.", { bad: true });
  busy = "";
  draw();
  told("");
}

export function setlist(status) {
  if (!status) return;
  if (status !== last && !busy) mine = null; // the program knows my click too
  last = status;
  draw();
}

export function startSetlist() {
  $("#setlist").addEventListener("click", (e) => {
    const button = e.target.closest("[data-do]");
    if (button) change(button);
  });
}
