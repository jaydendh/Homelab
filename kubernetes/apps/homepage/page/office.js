// The office tab and its small picture on the Overview: labels, the list, the profile and the look editor.
// crowd.js decides where people are, scene.js draws them. This file joins both to the news from the lab.
import { Crowd, doingWord, placeWord, stateWord } from "./crowd.js";
import { $, $$, calm, fill, get, html, moment, plural } from "./dom.js";
import { CHOICES, PLAYERS, Wardrobe, randomLook } from "./looks.js";
import { Laptop } from "./laptop.js";
import { FLOOR, slide } from "./plan.js";

const EVERY = 3000;
const FIELDS = [["name", "Name"], ["size", "Build"], ["skin", "Skin"], ["cut", "Hair style"], ["hair", "Hair colour"], ["face", "Face"], ["top", "Outfit"], ["coat", "Outfit colour"], ["legs", "Trousers"], ["hat", "Headwear"], ["hatc", "Accent colour"], ["tool", "Carries"]];

export function startOffice() {
  const stage = $("#stage"), mini = $("#mini");
  const crowd = new Crowd({ calm }), people = crowd.people, looks = [], labels = [], rows = [];
  let scene = null, news = null, skew = 0, chosen = null, editing = false, signs = [];
  const portraits = new Set(); // keys of faces that must be drawn again
  const index = () => people.findIndex((p) => p.key === chosen);
  const wide = () => innerWidth > 1080;

  const store = { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) };
  const wardrobe = new Wardrobe(store, (change) => {
    fetch("/api/look", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }).catch(() => {}); // the next news tries again
  });

  const laptop = new Laptop($("#laptop"));
  function openLaptop(key) {
    choose(key);
    laptop.open(key);
    live();
  }

  // ---- labels in the building ----

  const move = (node, [x, y]) => { node.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; };
  function hang() {
    for (const s of signs) s.node.remove();
    const top = crowd.plan.floors - 1;
    signs = [["Training", -2.2, 0], ["Lounge", 3, 0], ["Printer room", 15, 0], ["Trophies", 20.2, 0], ["Server room", slide(1, 3), 1], ["Meeting room", slide(1, 15), 1], ["Terrace", slide(top, 15), top],
      ...crowd.plan.off.map(([left, f], i) => [looks[people.findIndex((p) => p.office === i)]?.name, left + 1.5, f])]
      .map(([text, x, f], i) => {
        const node = document.createElement("span");
        node.className = "rm";
        node.textContent = text ?? "Empty office";
        stage.append(node);
        return { node, x, y: 2.6 + FLOOR * f, empty: text === undefined, own: i >= 7 && text !== undefined };
      });
    fill($("#lift"), html`${Array.from({ length: crowd.plan.floors }, (_, f) => html`<button data-floor="${f}" aria-label="Go to floor ${f + 1}">${f + 1}</button>`).reverse()}`);
    const n = crowd.plan.off.length - people.length;
    $("#room").textContent = `${plural(people.length, "agent")}, ${crowd.plan.floors} floors, ${n ? plural(n, "empty office") : "no empty office"}`;
  }
  $("#lift").onclick = (e) => { const f = e.target.dataset.floor; if (f !== undefined) scene?.floor(Number(f)); };

  function place() {
    const w = stage.clientWidth, scale = scene.perMetre(), taken = [];
    for (const s of signs) { // from afar the names of the people are enough
      const at = scene.spot(s.x, s.y, 0.2);
      move(s.node, at);
      s.node.style.opacity = scale < (s.own ? 48 : 26) || at[0] < 40 || at[0] > w - 40 ? 0 : s.empty ? 0.55 : 1;
    }
    people.forEach((p, i) => {
      const node = labels[i], bubble = node.firstChild, at = scene.at(i), far = scale < 16 && p.key !== chosen && p.kind !== "wait" && !p.say, half = far ? 14 : w < 700 ? 44 : 62;
      while (taken.some((q) => Math.abs(q[0] - at[0]) < q[2] + half && Math.abs(q[1] - at[1]) < 23)) at[1] -= 24;
      taken.push([...at, half]);
      move(node, at);
      const picked = p.key === chosen;
      node.classList.toggle("far", far); // on a phone the whole stage fits, with only the numbers
      node.style.visibility = at[0] < 4 || at[0] > w - 4 || at[1] < 14 ? "hidden" : "";
      node.style.zIndex = p.say ? 4 : picked ? 3 : 2;
      if (p.say && bubble.textContent !== p.say) bubble.textContent = p.say;
      bubble.hidden = !p.say;
      const x = Math.max(8, Math.min(w - 8, at[0]));
      bubble.style.setProperty("--x", `${(Math.max(100, Math.min(w - 100, x)) - at[0]).toFixed(0)}px`);
    });
  }

  // ---- people come and go ----

  function arrive(p) {
    looks.push(wardrobe.get(p.key, p.agent.title));
    const label = document.createElement("button");
    label.className = "who";
    label.append(Object.assign(document.createElement("em"), { hidden: true }), document.createElement("span"));
    label.onclick = () => choose(p.key);
    stage.append(label);
    labels.push(label);
    const row = document.createElement("button");
    row.innerHTML = '<canvas width="120" height="120"></canvas><span><b></b><small></small></span><span class="pill"></span>';
    row.onclick = () => {
      choose(p.key);
      if (wide()) $(".stagebox").scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
    };
    $("#ros").append(row);
    rows.push(row);
    portraits.add(p.key);
  }

  function hear(data) {
    skew = data.now - Date.now();
    news = data;
    const changed = wardrobe.merge(data.looks); // before anybody arrives, so that they come in dressed
    const { came, left, grew } = crowd.sync(data.agents);
    for (const i of left) {
      labels.splice(i, 1)[0].remove();
      rows.splice(i, 1)[0].remove();
      looks.splice(i, 1);
      scene?.leave(i);
    }
    came.forEach(arrive);
    if (came.length || grew) scene?.grow();
    people.forEach((p, i) => {
      if (!changed.includes(p.key) || came.includes(p)) return;
      Object.assign(looks[i], wardrobe.get(p.key, p.agent.title));
      dress(p.key);
    });
    if (came.length || left.length || changed.length) names();
    if (came.length || left.length || grew || changed.length) hang();
    if (index() < 0 && people.length) choose(people[0].key, false);
    if (calm) {
      drawn = false;
      scene?.wake();
    }
    live();
  }

  function dress(key) { // a look changed
    const i = people.findIndex((p) => p.key === key);
    scene?.rebuild(i);
    portraits.add(key);
  }

  // ---- words ----

  function names() {
    people.forEach((p, i) => {
      const { name } = looks[i], job = name === p.agent.title ? p.agent.job : `${p.agent.title}, ${p.agent.job.toLowerCase()}`;
      labels[i].lastChild.textContent = name;
      labels[i].lastChild.dataset.player = `P${p.office + 1}`;
      labels[i].style.setProperty("--player", PLAYERS[p.office % PLAYERS.length]);
      labels[i].setAttribute("aria-label", `${name}, ${job}`);
      rows[i].querySelector("b").textContent = name;
      rows[i].querySelector("small").textContent = job;
    });
    if ($("#cname") && index() >= 0) $("#cname").textContent = looks[index()].name;
  }

  function live() {
    const words = people.map(stateWord), count = (w) => words.filter((x) => x === w).length;
    people.forEach((p, i) => {
      const pill = rows[i].querySelector(".pill");
      if (pill.textContent !== words[i]) pill.textContent = words[i];
      pill.classList.toggle("wait", p.agent.state === "waiting");
    });
    const waiting = count("Waiting for you"), online = news?.online;
    const sum = [[count("Working"), "working"], [count("Working together"), "working together"], [count("On a break"), "on a break"], [waiting, "waiting for you"]].filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(", ");
    $("#count").textContent = online ? sum || "No news from anybody yet" : "";
    $("#ovw").hidden = !waiting;
    $("#ovw").textContent = `${waiting} waiting for you`;
    const top = people.find((p) => p.agent.state === "waiting") ?? people.find((p) => p.agent.state === "working");
    $("#ovt").textContent = !news ? "Asking the office" : !online ? "The agent office is offline" : top ? `${looks[people.indexOf(top)].name}: ${doingWord(top)}` : "Nobody has work right now";
    $("#ovs").textContent = !news ? "" : !online ? "What the agents do is not known right now." : sum;
    $("#offline").hidden = !news || online;
    $("#offline").textContent = news && !online ? `The agent office is offline${news.at ? ` since ${moment(news.at * 1000)}` : ""}. The agents are here, but what they do is not known. They walk around just for show.` : "";
    profile();
    const i = people.findIndex((p) => p.key === laptop.key);
    if (i >= 0) laptop.about({ name: looks[i].name, state: stateWord(people[i]), online: Boolean(online), agent: people[i].agent });
  }

  // ---- the profile and the look editor ----

  function profile() {
    const p = people[index()];
    if (!p || !$("#dst")) return;
    const a = p.agent;
    $("#dst").textContent = stateWord(p);
    $("#dst").classList.toggle("wait", a.state === "waiting");
    if (editing) return;
    $("#dnow").textContent = doingWord(p);
    fill($("#dmore"), html`${a.task && html`<p class="sub">Task: ${a.task}</p>`}${a.chats > 1 && html`<p class="sub">${a.chats} chats are open. This is the busiest one.</p>`}<p class="sub">${placeWord(p)}</p>`);
    fill($("#dabout"), html`${a.about || "Nobody wrote down what this agent does."}`);
    fill($("#dd"), a.steps.length ? html`${a.steps.map((s) => html`<li>${s.text}<small>${moment(s.at)}</small></li>`)}` : html`<li>Nothing yet that the office remembers</li>`);
  }

  function open(edit) {
    editing = edit;
    const i = index(), p = people[i], look = looks[i];
    people.forEach((q, j) => {
      labels[j].setAttribute("aria-pressed", String(j === i));
      rows[j].setAttribute("aria-pressed", String(j === i));
    });
    const field = ([k, title]) => html`<label>${title}${CHOICES[k] ? html`<select id="f-${k}">${CHOICES[k].map((o) => html`<option${o === look[k] ? html` selected` : ""}>${o}</option>`)}</select>`
      : k === "name" ? html`<input id="f-name" maxlength="18" autocomplete="off" value="${look.name}">` : html`<input id="f-${k}" type="color" value="${look[k]}">`}</label>`;
    $("#det").innerHTML = html`<div class="top2"><canvas id="face" width="240" height="240"></canvas><div><h2 id="cname"></h2><p class="sub">${p.agent.title}, ${p.agent.job.toLowerCase()}</p><p class="pill" id="dst"></p></div><button class="btn${edit ? " q" : ""}" id="edit">${edit ? "Back to profile" : "Edit look and name"}</button></div>${edit
      ? html`<div class="form">${FIELDS.map(field)}</div><div class="acts"><button class="btn" id="done">Done</button><button class="btn q" id="mix">Surprise me</button><button class="btn q" id="reset">Reset look</button></div>`
      : html`<h3>Doing now</h3><p class="now" id="dnow"></p><div id="dmore"></div><button class="btn" id="peek">Look at the laptop</button><h3>What it does</h3><p id="dabout"></p><h3>What it has done</h3><ol id="dd"></ol>`}`;
    $("#edit").onclick = () => { open(!edit); $("#edit").focus(); };
    if (!edit) $("#peek").onclick = () => openLaptop(p.key);
    if (edit) {
      const save = (value) => {
        wardrobe.set(p.key, value, Math.round(Date.now() + skew));
        Object.assign(looks[index()], wardrobe.get(p.key, p.agent.title));
        dress(p.key);
        names();
        hang();
      };
      for (const [k] of FIELDS) $(`#f-${k}`).oninput = (e) => {
        const text = k === "name" ? e.target.value.replace(/[\p{C}\p{Z}]+/gu, " ").trim() : e.target.value;
        save({ ...looks[index()], [k]: text || p.agent.title.slice(0, 18) });
      };
      $("#done").onclick = () => { open(false); $("#edit").focus(); };
      $("#mix").onclick = () => { save(randomLook(looks[index()].name)); open(true); $("#mix").focus(); };
      $("#reset").onclick = () => { save(null); open(true); $("#reset").focus(); };
    }
    names();
    profile();
    portraits.add(p.key);
  }

  function choose(key, go = true) {
    chosen = key;
    open(false);
    scene?.select(index(), go);
    if (go && !wide()) $("#det").scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
  }

  // ---- the clockwork ----

  for (const b of $$("[data-cam]")) b.onclick = () => {
    if (b.dataset.cam === "all") scene?.whole();
    else scene?.zoom(b.dataset.cam === "in" ? 1.35 : 1 / 1.35);
  };
  const beside = () => scene?.panel(wide() ? 372 : 0); // the profile covers that much of the stage
  addEventListener("resize", beside);

  let was = performance.now(), words = 0, drawn = false;
  function paint() { // one face per frame
    const [key] = portraits;
    portraits.delete(key);
    const i = people.findIndex((p) => p.key === key);
    if (i < 0) return;
    const canvas = rows[i].querySelector("canvas");
    scene.portrait(i, canvas);
    const face = $("#face");
    if (key === chosen && face) {
      const x = face.getContext("2d");
      x.clearRect(0, 0, face.width, face.height);
      x.drawImage(canvas, 0, 0, face.width, face.height);
    }
  }
  function frame() {
    requestAnimationFrame(frame);
    const now = performance.now(), office = !$("#office").hidden, small = !$("#overview").hidden;
    if (document.hidden || (!office && !small)) return void (was = now);
    const dt = Math.min(0.1, (now - was) / 1000);
    if (small && dt < 0.08) return; // the small picture needs no more than 12 frames a second
    was = now;
    if (!calm) crowd.step(dt);
    if (scene && people.length) {
      if (small && (!calm || !drawn)) {
        mini.dt = dt;
        scene.shot(mini);
        drawn = true;
      } else if (office) {
        if (portraits.size) paint();
        if (scene.tick(dt)) place();
      }
    }
    if ((words += dt) > 0.4) {
      words = 0;
      live();
    }
  }

  let busy = false;
  async function ask() {
    if (busy || document.hidden || !$("#dashboard").hidden) return;
    busy = true;
    const data = await get("/api/agents");
    busy = false;
    if (data) hear(data);
    else if (news) hear({ ...news, now: Date.now() + skew, online: false, agents: news.agents.map((a) => ({ ...a, state: "quiet", doing: "", with: null })) });
  }

  async function build() {
    const line = $("#load");
    await ask();
    try {
      const { start } = await import("./scene.js");
      scene = await start({ stage, canvas: $("#cv"), people, lift: crowd.lift, plan: crowd.plan, looks, calm, onPick: (i) => choose(people[i].key), onLaptop: (i) => openLaptop(people[i].key), say: (text) => { line.textContent = text; } });
      line.hidden = true;
      scene.grow(); // somebody may have come while it was built
      scene.select(index(), false);
      beside();
      scene.resize();
    } catch (error) {
      console.error(error);
      scene = null;
      line.textContent = "This browser could not draw the 3D office. The list and the profiles still work.";
    }
  }
  setInterval(ask, EVERY);
  build();
  frame();
  return { crowd, scene: () => scene, hear };
}
