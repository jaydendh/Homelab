// The Media tab: what is playing, new, on its way and coming up.
import { bytes } from "./charts.js";
import { $, ago, bar, calm, fill, html, plural, row, tab } from "./dom.js";

const APPS = { jellyfin: "Jellyfin", sonarr: "Sonarr", radarr: "Radarr", prowlarr: "Prowlarr" };
const STATE = { queued: "Waiting for its turn", paused: "Paused", filing: "Done, moving to the library", stuck: "Needs a look" };

const shut = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const day = (iso) => {
  const d = new Date(iso), n = Math.round((shut(d) - shut(new Date())) / 864e5);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};
const poster = (x) => html`<span class="art"><b aria-hidden="true">${x.title.slice(0, 1)}</b>${x.poster && html`<img src="${x.poster.startsWith("data:") ? x.poster : `/api/poster/${x.poster}`}" alt="" loading="lazy">`}</span>`;

// ---- the two lists over the picture: the middle line is bright, the others fade away from it ----

const reels = [], LINE = 42;
function reel(names, counts) {
  const box = $("#reel");
  // nothing to list: say so in the same place, once Jellyfin has answered
  box.hidden = !names.length && !counts;
  if (!names.length && counts) return void (reels.length = 0, fill(box, html`<section><h2>New in the library</h2><p class="empty">Nothing yet</p><p>Movies and shows appear here as soon as Jellyfin has them.</p></section>`));
  fill(box, html`${names.map(([name, list], r) => html`<section><h2>${name}</h2><ul data-reel="${r}">${list.map((x, i) => html`<li><button data-line="${i}" tabindex="-1"><b>${x.title}</b><small>${x.side}</small></button></li>`)}</ul></section>`)}`);
  reels.length = names.length;
  names.forEach(([, list], r) => { reels[r] = { size: list.length, at: Math.min(reels[r]?.at ?? Math.min(3, list.length - 1), list.length - 1) }; });
  turn();
}
function turn() {
  for (const ul of document.querySelectorAll("#reel ul")) {
    const { at } = reels[ul.dataset.reel];
    [...ul.children].forEach((li, i) => {
      const off = i - at;
      li.style.transform = `translateY(${off * LINE}px)`;
      li.style.opacity = off ? Math.max(0, 0.72 - Math.abs(off) * 0.17) : 1;
      li.style.visibility = Math.abs(off) > 3 ? "hidden" : "";
      li.classList.toggle("on", !off);
    });
  }
}
setInterval(() => {
  const box = $("#reel");
  if (calm || document.hidden || !box.offsetParent || box.matches(":hover")) return;
  for (const r of reels) r.at = (r.at + 1) % r.size;
  turn();
}, 3200);

let last = null;
function draw(answer) {
  const m = last = answer ?? last, box = $("#shelf");
  reel(m ? [["New in the library", m.new.map((x) => ({ title: x.title, side: x.about }))], ["Coming up", m.soon.map((x) => ({ title: x.title, side: new Date(x.at).toLocaleDateString([], { month: "short", day: "numeric" }) }))], ["Downloading", m.loading.map((x) => ({ title: x.title, side: x.state === "stuck" ? "Needs a look" : `${x.percent}%` }))]].filter(([, list]) => list.length).slice(0, 2) : [], m?.counts);
  if (!m) return fill(box, html`<section class="p"><p class="sub">Asking the media apps</p></section>`);
  if (!m.keys.length) return fill(box, html`<section class="p"><h2>No keys yet</h2><p class="sub">Jellyfin, Sonarr, Radarr and Prowlarr each need a key before they tell this page anything. The homepage's README has the steps.</p></section>`);
  const has = (k) => m.keys.includes(k), ok = (k) => has(k) && !m.failed.includes(k);
  const silent = m.failed.map((k) => APPS[k]), missing = Object.values(m.missing).reduce((a, b) => a + b, 0);
  const counts = m.counts ? [[m.counts.movies, "movies"], [m.counts.shows, "shows"], [m.counts.episodes, "episodes"]] : [];
  const days = Map.groupBy ? Map.groupBy(m.soon, (s) => day(s.at)) : m.soon.reduce((all, s) => all.set(day(s.at), [...(all.get(day(s.at)) ?? []), s]), new Map());
  fill(box, html`${silent.length > 0 && html`<p class="note" role="status">No answer from ${silent.join(", ")}, so their part is missing.</p>`}
<div class="grid">
<section class="p w12 shelfsum"><div class="nums">${counts.map(([n, t]) => html`<div><b>${n.toLocaleString()}</b><span>${t}</span></div>`)}${(ok("sonarr") || ok("radarr")) && html`<div><b>${missing.toLocaleString()}</b><span>still missing</span></div>`}</div>
${m.disks.map((d) => html`<div class="space">${bar("Disk", (1 - d.free / d.total) * 100)}<p class="sub">${bytes(d.free)} of ${bytes(d.total)} free</p></div>`)}</section>
${m.playing.length > 0 && html`<section class="p w12"><h2>Playing now</h2><ul class="now">${m.playing.map((x) => html`<li>${poster(x)}<div><b>${x.title}</b><small>${x.about}</small><div class="prog"><i style="width:${x.percent ?? 0}%"></i></div><small>${[x.paused ? "Paused" : "", x.minutes_left == null ? "" : `${x.minutes_left} min left`, x.converted ? "Converted on the graphics card" : ""].filter(Boolean).join(", ")}</small></div></li>`)}</ul></section>`}
${ok("jellyfin") && m.new.length > 0 && html`<section class="p w12"><h2>New in the library</h2>${html`<ul class="posters">${m.new.map((x) => html`<li>${poster(x)}<b title="${x.title}">${x.title}</b><small>${x.about}</small></li>`)}</ul>`}</section>`}
${(ok("sonarr") || ok("radarr")) && html`<section class="p w7"><h2>Downloads<small>${m.loading.length || ""}</small></h2>${m.loading.length ? html`<ul class="loads">${m.loading.map((d) => html`<li><div class="row"><b>${d.title}</b><small class="${d.state === "stuck" ? "bad" : ""}">${d.state === "loading" ? (d.seconds ? `${ago(d.seconds)} left` : "Loading") : STATE[d.state]}</small></div><div class="prog"><i class="${d.state === "stuck" ? "stuck" : ""}" style="width:${d.percent}%"></i></div><small>${[d.about, d.quality, d.size ? `${d.percent}% of ${bytes(d.size)}` : ""].filter(Boolean).join(", ")}</small>${d.why && html`<p class="bad">${d.why}</p>`}</li>`)}</ul>` : html`<p class="sub">Nothing is downloading.</p>`}</section>
<section class="p w5"><h2>Coming up</h2>${m.soon.length ? [...days].map(([name, list]) => html`<h3>${name}</h3><ul>${list.map((s) => html`<li class="row"><div><b>${s.title}</b><small>${s.about}</small></div><small>${s.have ? "In the library" : ""}</small></li>`)}</ul>`) : html`<p class="sub">Nothing in the next three weeks.</p>`}</section>`}
${m.health.length > 0 && html`<section class="p w12"><h2>What the apps complain about<small>${m.health.length}</small></h2><ul>${m.health.map((h) => html`<li class="row"><div><b>${h.app}</b><small class="${h.bad ? "bad" : ""}">${h.text}</small></div></li>`)}</ul></section>`}
</div>`);
}

// The way in to each app, from /api/status and not from the apps, so it stays when one of them is down.
export function mediaApps(status) {
  if (!status) return;
  const all = status.groups.flatMap((g) => g.services), link = (s, words = s.name) => (s.url ? html`<a class="link" href="${s.url}">${words}</a>` : words);
  const word = (s) => (s.up == null ? "Asking" : s.up ? "Up" : html`<span class="bad">Down${s.since ? ` for ${ago(status.now - s.since)}` : ""}</span>`);
  const argo = all.find((s) => s.id === "argocd"), pods = all.find((s) => s.id === "headlamp");
  fill($("#mediaapps"), html`<div class="grid"><section class="p w12"><h2>Open the apps</h2>
<ul>${status.groups.find((g) => g.name === "Watch and download").services.map((s) => row(link(s), word(s), s.about))}</ul>
<p class="sub more">If one is down, its page won't open. See why in ${link({ url: argo.url && `${argo.url}/applications/argocd/media` }, "Argo CD")}, or read its logs in ${link(pods)}.</p></section></div>`);
}

export const media = tab("media", 20000, draw);
// A picture that doesn't load leaves the first letter of the title.
export const startMedia = () => {
  $("#reel").onclick = (e) => {
    const line = e.target.closest("[data-line]");
    if (line) { reels[line.closest("ul").dataset.reel].at = +line.dataset.line; turn(); }
  };
  $("#shelf").addEventListener("error", (e) => { if (e.target.tagName === "IMG") e.target.remove(); }, true);
};
