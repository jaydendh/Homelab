// This week's tasks from Setlist, to look at. Ticking happens in Setlist itself.
import { $, bar, fill, html, plural } from "./dom.js";

const date = (iso) => new Date(`${iso}T12:00:00`); // noon, so no time zone moves it to another day
const show = (d) => d.toLocaleDateString([], { month: "short", day: "numeric" });
const DAY = 864e5;

function when(task, today) {
  if (!task.due) return "";
  const days = Math.round((date(task.due) - date(today)) / DAY);
  return days < 0 ? `Due ${show(date(task.due))}, ${plural(-days, "day")} late` : days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due ${show(date(task.due))}`;
}
const STATUS = { doing: "Started", waiting: "Waiting" };

// A task that is only in the week's own list, in the roadmap's README, belongs to no area.
const line = (t, today) => {
  const due = t.done ? "" : when(t, today), started = STATUS[t.status], side = started && due ? `${started}, ${due[0].toLowerCase()}${due.slice(1)}` : started || due;
  return html`<li class="${t.done ? "task did" : "task"}"><i aria-hidden="true"></i><div><b>${t.title}</b><small>${[t.area === "README" ? "" : t.area, t.pinned && !t.done && "Pinned"].filter(Boolean).join(", ")}</small></div><small class="${due.endsWith("late") ? "bad" : ""}">${t.done ? "Done" : side}</small></li>`;
};

// A small line under the roadmap on the Overview.
export function week(status) {
  const w = status?.week;
  if (!w) return "";
  const left = w.tasks.filter((t) => !t.done);
  return html`<a class="nextup" href="#setlist"><b>${left.length ? `${plural(left.length, "task")} left this week` : "This week is done"}</b>${left[0] && html`<small>Next: ${left[0].title}</small>`}</a>`;
}

export function setlist(status) {
  if (!status) return;
  const w = status.week, box = $("#week");
  $("#weekdays").textContent = w ? `${show(date(w.monday))} to ${show(new Date(+date(w.monday) + 6 * DAY))}` : "";
  if (!w) {
    fill(box, html`<section class="p"><h2>${status.week_ready ? "Setlist does not answer" : "Setlist is not connected yet"}</h2><p class="sub">${status.week_ready ? "I ask again every minute. If this stays, check Setlist and the key's rights in Cloudflare." : "It needs a key that can only read this week's tasks. The homepage's README has the steps."}</p></section>`);
    return;
  }
  const done = w.tasks.filter((t) => t.done), open = w.tasks.filter((t) => !t.done), left = 6 - Math.round((date(w.today) - date(w.monday)) / DAY);
  const pace = !w.tasks.length ? "" : !open.length ? "Everything is done." : done.length >= w.due ? "You are on track." : `${w.due} by tonight would be on track.`;
  fill(box, html`<section class="p weektop"><div><span class="big">${done.length}<small> of ${w.tasks.length} done</small></span><p class="sub">${pace} ${left > 0 ? `${plural(left, "day")} left after today.` : "Today is the last day."}</p></div>${bar("Done", w.tasks.length ? (100 * done.length) / w.tasks.length : 0)}<a class="btn on" href="${w.link}">Open Setlist</a></section>
<div class="grid"><section class="p w7"><h2>To do<small>${open.length}</small></h2><ul>${open.map((t) => line(t, w.today))}</ul>${!open.length && html`<p class="sub">${w.tasks.length ? "Nothing left this week." : "Nothing is planned for this week yet."}</p>`}</section>
<section class="p w5"><h2>Done<small>${done.length}</small></h2><ul>${done.map((t) => line(t, w.today))}</ul>${!done.length && html`<p class="sub">Nothing yet.</p>`}</section></div>`);
}
