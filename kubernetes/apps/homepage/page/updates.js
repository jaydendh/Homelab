// The Updates tab: which version runs, which is the newest, and what changed in between.
import { $, $$, fill, html, moment, plural, tab } from "./dom.js";

const STEP = { big: "Big step", medium: "New features", small: "Small fixes" };
const RANK = { big: 0, medium: 1, small: 2 };
let list = null, open = null;

const short = (tag) => tag.replace(/^v(?=\d)/, "");
const many = (have) => (have.length ? have.map(short).join(" and ") : "Not known");

// What I hand to the Claude that lives in the cluster: it may only open a pull request.
const words = (a) => `Please update ${a.name} in my homelab from ${many(a.have)} to ${short(a.newest)}.
${a.file ? `The version is in ${a.file} in the Homelab repository. Other files may use it too, so look for them.` : a.tip}
First read the release notes in between (${a.link}) and tell me what could break and what I should back up.
${a.file ? "Then make a branch, change the version, change the digest too if there is one, and give me the link to open the pull request. I merge it myself." : "Then give me the steps. Don't run them."}`;

const one = (a) => html`<li class="find ${open === a.id ? "up" : ""}"><button class="sumline" data-app="${a.id}" aria-expanded="${open === a.id}"><span class="lvl ${a.step}">${STEP[a.step]}</span><span><b>${a.name}</b><small>${a.about}</small></span><span class="vers"><b>${many(a.have)}</b> to <b>${short(a.newest)}</b><small>${[a.at && `Out since ${moment(Date.parse(a.at))}`, a.behind > 1 && `${plural(a.behind, "version")} behind`].filter(Boolean).join(", ")}</small></span></button>
${open === a.id && html`<div class="fmore">${a.careful && html`<p class="bad">The notes speak of a breaking change. Read them first.</p>`}${a.tip && html`<p>${a.tip}</p>`}
<div class="acts"><button class="btn on" data-copy="${a.id}">Copy the request for Claude</button>${a.link && html`<a class="btn q" href="${a.link}">All release notes</a>`}</div><p class="sub" id="copied" role="status">Paste it in the homelab chat. Claude makes the pull request, and you merge it.</p>
${a.notes.map((n) => html`<h3>${short(n.version)}${n.at && html`<small>${moment(Date.parse(n.at))}</small>`}</h3><p class="notes">${n.text || "No notes."}</p>`)}</div>`}</li>`;

function draw(answer) {
  if (answer) list = answer.apps;
  const box = $("#versions");
  if (!list) return fill(box, html`<section class="p"><p class="sub">Looking up the newest versions. The first time takes about a minute.</p></section>`);
  const of = (state) => list.filter((a) => a.state === state), news = of("new").sort((a, b) => b.careful - a.careful || RANK[a.step] - RANK[b.step]);
  const line = (a, side) => html`<li class="row"><div><b>${a.name}</b><small>${a.about}</small></div><small>${side}</small></li>`;
  const quiet = [...of("follows").map((a) => line(a, `Follows ${a.have[0]}, newest is ${short(a.newest)}`)), ...of("unknown").map((a) => line(a, a.newest ? `Newest is ${short(a.newest)}, what runs is not known` : a.have.length ? `${many(a.have)}, the newest is not known` : "No answer yet"))];
  fill(box, html`<div class="grid"><section class="p w12"><div class="nums"><div><b>${news.length}</b><span>${news.length === 1 ? "update" : "updates"} to make</span></div><div><b>${news.filter((a) => a.step === "big").length}</b><span>big steps</span></div><div><b>${of("current").length}</b><span>up to date</span></div><div><b>${quiet.length}</b><span>can't be compared</span></div></div></section>
<section class="p w12"><h2>To update<small>${news.length || ""}</small></h2>${news.length ? html`<ul>${news.map(one)}</ul>` : html`<p class="sub">Everything that can be compared is up to date.</p>`}</section>
<section class="p w6"><h2>Up to date<small>${of("current").length || ""}</small></h2><ul>${of("current").map((a) => line(a, short(a.have[0])))}</ul></section>
<section class="p w6"><h2>Can't be compared<small>${quiet.length || ""}</small></h2>${quiet.length ? html`<ul>${quiet}</ul>` : html`<p class="sub">Nothing.</p>`}<p class="sub more">Updates of the machines themselves are in the <a class="link" href="#security">Security tab</a>.</p></section></div>`);
}

// The page has no https yet, and there the browser's own clipboard is closed.
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea"), back = document.activeElement;
    area.value = text;
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    back?.focus();
    return done;
  }
}

export const updates = tab("updates", 60000, draw);
export function startUpdates() {
  $("#versions").onclick = async (e) => {
    const app = e.target.closest("[data-app]")?.dataset.app, ask = e.target.closest("[data-copy]")?.dataset.copy;
    if (app) {
      open = open === app ? null : app;
      draw();
      $$("[data-app]").find((b) => b.dataset.app === app)?.focus();
    }
    if (ask) $("#copied").textContent = (await copy(words(list.find((a) => a.id === ask)))) ? "Copied. Paste it in the homelab chat. Claude makes the pull request, and you merge it." : "This browser does not allow copying.";
  };
}
