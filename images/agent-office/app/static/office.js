// The agent office page: takes the news from the server, adds the agents who are on a break (staff.js),
// hands everybody to Crew (scene.js), and shows what Crew says in 3D (world.js). Also the card, the
// two lists of buttons and the form.
//
// Rules this file keeps:
//  - Texts from the server only ever go in with textContent, never as HTML.
//  - No inline styles: setting element.style from here is fine, a style="..." in HTML is not.
//  - Nothing is drawn while the tab is hidden or out of sight; the lists and the card go on out of sight.
//  - Whoever has the keyboard keeps it when a button moves or goes away, and focus() never scrolls the page (one exception: the form's field with a mistake, so that the dialog shows it and its message).
//  - Inside another page (the homepage's tab) the wheel and swipes stay with that page until somebody steps in.

import { Crew, describe, ago, plan as planFor, STATE_TEXT } from './scene.js';
import { Staff, atWork as isAtWork, jobOf as cardJob } from './staff.js';
import { World } from './world.js';
import { bestColumns, terraces } from './space.js';
import { portrait } from './people.js';
import { COLORS, HATS, CUTS, HAIR, SKIN, colorOf, labelOf, look, sameLook } from './looks.js';
import { tidyName, check, request } from './request.js';

const $ = (id) => document.getElementById(id);

// A small helper to build elements. Only for things the page itself writes or for textContent.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}
const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };

const STEPS_SHOWN = 5;
const keep = { preventScroll: true };          // focus() otherwise scrolls the page to the element
const NOBODY_IN = 'Nobody in';

/* ---------- what we know ---------- */

let data = { now: 0, people: [], teams: {}, looks: {} };    // the newest news, with everybody in the building
let receivedAt = performance.now();              // when it arrived, to age the server's clock
let selected = null;                             // { kind: 'person', id, role } or { kind: 'desk', machine } (a session's empty office)
const staff = new Staff();

// "Now" by the server's clock. The server only sends its time with the news, so the time since then
// is added by the browser's stopwatch (not its calendar), and times such as "2 min ago" stay right.
const serverNow = () => data.now + (performance.now() - receivedAt);

const teamOf = (machine) => (Object.hasOwn(data.teams, machine) ? data.teams[machine] : []);
const agentOf = (machine, name) => teamOf(machine).find((a) => a.name === name) ?? null;
// The look somebody saved for a name on a machine, or null. The names come from the server: only own entries count ('__proto__' is not one).
const savedOf = (machine, name) => {
  const mine = Object.hasOwn(data.looks, machine) ? data.looks[machine] : null;
  return mine && typeof mine === 'object' && Object.hasOwn(mine, name) ? mine[name] : null;
};
const personById = (id) => data.people.find((p) => p.id === id) ?? null;
const working = (person) => isAtWork(person.state);       // resting (after Stop) and on a break are not at work

// What somebody is doing, for the signs, the buttons and the card. A figure that is walking out
// always shows "working" (handing in the report), which says nothing about the person: if they
// came back, the server's own state counts.
const stateOf = (figure, person) => (figure && !figure.leaving ? figure.doing : person ? person.state : 'off');

/* ---------- who looks like what ---------- */

const styleOf = (person) => look(person, person.parent === null ? null : agentOf(person.machine, person.role), savedOf(person.machine, person.role));
// The same without the saved look: what "Back to default" goes back to.
const defaultOf = (person) => look(person, person.parent === null ? null : agentOf(person.machine, person.role));

// The color of whoever an office belongs to: the person in it, or else a Claude session.
function tintOf(room) {
  const person = room.occupant && (personById(room.occupant) ?? crew.figures().find((f) => f.id === room.occupant)?.person);
  if (person) return colorOf(styleOf(person).color);
  // An empty office of a session (its id starts with 'desk:', as in scene.js) wears Claude's saved look, else clay. Every room has its machine.
  return room.id.startsWith('desk:') ? colorOf(look({ parent: null, id: room.id, role: 'claude' }, null, savedOf(room.machine, 'claude')).color) : colorOf('clay');
}

// What a person is called: the sign of their office ("claude: Homelab", "builder 2"), or their role.
const nameOf = (person) => crew.floor().rooms.find((r) => r.kind === 'office' && r.occupant === person.id)?.sign || person.role;

/* ---------- the crew and the 3D stage ---------- */

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const stage = $('stage'), loading = $('loading');
const crew = new Crew({ width: 22 + 66 * 5, still: reduceMotion.matches });
let world = null, builtPlan = null, builtTeams = '';

// How many rooms go next to each other, so that the whole office fills the stage.
function fitColumns() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h || !data.people.length) return;
  const rows = (cols) => terraces(planFor(data, 22 + 66 * cols));
  crew.resize(22 + 66 * (w < 620 ? Math.max(2, Math.round(w / 135)) : bestColumns(w, h, rows)));
}

// Inside another page? (The homepage shows the office in a frame.) Comparing the two is allowed across addresses.
const framed = window.top !== window;
if (framed) document.documentElement.classList.add('framed');
const grip = $('grip'), retry = $('retry'), problem = $('problem');
let hideLoading = 0;

// A problem with the 3D picture, in words. The lists, the card and the form go on working.
function say(text) {
  problem.hidden = !text;
  set(problem, text || '');
}

// Who has the wheel and a swipe: only ever the page around us, until somebody steps in.
function stepIn(inside) {
  if (!framed) return;
  document.documentElement.classList.toggle('inside', inside);
  world?.setInside(inside);
  set(grip, inside ? 'Done looking around' : 'Look around the office');
}
grip.onclick = () => stepIn(!document.documentElement.classList.contains('inside'));

function loadRooms() {
  clearTimeout(hideLoading);
  loading.hidden = false;
  loading.classList.remove('done');
  retry.hidden = true;
  $('loadframe').hidden = false;
  set($('loadtext'), 'Switching on the lamps...');
  $('loadbar').style.transform = 'scaleX(0)';
  world.load((share) => { $('loadbar').style.transform = `scaleX(${share})`; })
    .then(() => { loading.classList.add('done'); hideLoading = setTimeout(() => { loading.hidden = true; }, 600); })
    .catch((error) => {
      set($('loadtext'), `The rooms did not load: ${error.message}. The lists, the card and the form still work.`);
      $('loadframe').hidden = true;
      retry.hidden = false;
      console.error(error);
    });
}
retry.onclick = () => { loadRooms(); $('scene').focus(keep); };

function startWorld() {
  try {
    world = new World(stage, { onPick: pick, still: reduceMotion.matches, framed, onLost: (lost) => say(lost ? 'The 3D picture was lost: the browser or the phone put it away. It comes back by itself. The lists work meanwhile.' : '') });
  } catch {
    loading.hidden = true;
    stage.classList.add('flat');
    grip.hidden = true;
    set($('flat'), 'This browser can not show 3D (WebGL is off). The people are in the lists.');
    $('flat').hidden = false;
    return;
  }
  grip.hidden = !framed;
  stepIn(false);
  loadRooms();
}

reduceMotion.addEventListener('change', () => {
  crew.still = reduceMotion.matches;
  if (world) world.still = reduceMotion.matches;
  if (crew.still) crew.settleAll(Date.now());    // nobody keeps walking: everybody stands where they belong
});
new ResizeObserver(() => fitColumns()).observe(stage);

const view = {
  styleOf,
  nameOf,
  lit: (roomId) => crew.lit(roomId),
  // What is on the screen in an office: the work of whoever sits there, or a campfire while they are out.
  screenOf: (room) => { const f = figureById.get(room.occupant); return f?.seated && ['typing', 'reading', 'working', 'thinking', 'waiting'].includes(f.doing) ? f.doing : 'away'; },
  tag(room) {
    if (!room.sign) return null;
    if (room.kind !== 'office') return { text: room.sign, state: 'room', chosen: false };
    const person = room.occupant && personById(room.occupant);
    return { text: room.sign, state: stateOf(figureById.get(room.occupant), person), chosen: shown?.mode === 'person' ? room.occupant === shown.person.id : shown?.mode === 'desk' && shown.room === room.id };
  },
  get chosen() { return { person: shown?.mode === 'person' ? shown.person.id : null, room: shown?.mode === 'desk' ? shown.room : null }; },
};
let figureById = new Map();

function pick(found) {
  if (!found) return;
  stepIn(true);                                    // a click on the office is a step in
  if (found.person) { const f = figureById.get(found.person); if (f) select({ kind: 'person', id: f.id, role: f.person.role, style: styleOf(f.person) }); return; }
  const room = found.room;
  if (room.kind === 'vacant') openForm();
  else if (room.kind !== 'office') world.visit({ room: room.id });
  else if (room.occupant && personById(room.occupant)) select({ kind: 'person', id: room.occupant, role: room.role }, room.id);
  else select({ kind: 'desk', machine: room.machine, room: room.id }, room.id);
}

$('whole').onclick = () => world?.whole();
$('left').onclick = () => world?.turn(90, 0);
$('right').onclick = () => world?.turn(-90, 0);
$('closer').onclick = () => world?.zoom(0.7);
$('farther').onclick = () => world?.zoom(1.4);

/* ---------- the card ---------- */

const who = $('who');
let shown = null;        // what the card shows now: { key, mode, person?, room?, machine?, parts }

function resolve() {
  if (!selected) return null;
  if (selected.kind === 'desk') {
    const room = crew.floor().rooms.find((r) => r.id === selected.room), person = room?.occupant && personById(room.occupant);
    return person ? { key: 'person:' + person.id, mode: 'person', person } : { key: 'desk:' + selected.room, mode: 'desk', room: selected.room, machine: selected.machine };
  }
  const person = personById(selected.id);
  return person ? { key: 'person:' + person.id, mode: 'person', person } : { key: 'gone:' + selected.id, mode: 'gone', name: selected.role };
}

const machineTitle = (machine) => crew.floor().floors.find((f) => f.machine === machine)?.title ?? machine;
// While only one machine reports, no text names it: there is nothing to tell apart.
const many = () => crew.floor().floors.length > 1;
const machineText = (machine) => (many() ? machineTitle(machine) : '');

// Opens the card of somebody, and goes there: to the office if it was clicked, or else to the person.
function select(what, room = null) {
  selected = what;
  refreshUi();
  who.classList.add('open');
  cover();
  who.scrollTop = 0;
  if (room) world?.visit({ room }); else if (what.kind === 'person') world?.visit({ person: what.id });
}

// On a phone the card lies over the lower part of the stage: tell the camera how much of it, as a share.
function cover() {
  if (!world) return;
  const open = who.classList.contains('open') && getComputedStyle(who).position === 'fixed', box = stage.getBoundingClientRect();
  world.covered = open ? Math.max(0, box.bottom - who.getBoundingClientRect().top) / box.height / 2 : 0;
}

// Closes the card. If the keyboard was in it, it goes back to the button that opened it.
function closeCard() {
  const hadFocus = who.contains(document.activeElement), key = shown?.key;
  selected = null;
  who.classList.remove('open');
  cover();
  refreshUi();
  world?.whole();
  if (hadFocus) (buttons.get(key) ?? $('addopen')).focus(keep);
}

const field = (title, content) => el('dl', {}, title instanceof Node ? title : el('dt', { textContent: title }), content);

// Builds the card once for one person. refresh() then only changes the texts that changed.
function buildCard(now) {
  const face = el('canvas', { width: 192, height: 192 });
  const title = el('h2'), where = el('div', { className: 'where' }), state = el('span', { className: 'state' });
  const parts = { face, title, where, state };
  const close = el('button', { type: 'button', className: 'btn icon close', ariaLabel: 'Close', onclick: closeCard }, icon('M6 6l12 12M18 6 6 18'));
  const kids = [el('div', { className: 'hd' }, face, el('div', {}, title, where, state), close)];
  if (now.mode !== 'gone') {                                                       // somebody who has left can't be dressed
    parts.change = el('button', { type: 'button', className: 'btn quiet change', textContent: 'Change look', onclick: openLook });
    kids.push(parts.change);
  }
  if (now.mode === 'person') {
    for (const name of ['job', 'now', 'task', 'call']) parts[name] = el('dd');
    parts.taskTitle = el('dt');
    parts.stepsTitle = el('dt');
    parts.steps = el('ul', { className: 'steps' });
    parts.callField = field('How to call them in', parts.call);
    parts.taskField = field(parts.taskTitle, parts.task);
    parts.stepsField = field(parts.stepsTitle, el('dd', {}, parts.steps));
    kids.push(field('Doing now', parts.now), parts.taskField, field('Job', parts.job), parts.callField, parts.stepsField);
  } else {
    parts.note = el('p', { className: 'hint' });
    kids.push(parts.note);
  }
  const hadFocus = who.contains(document.activeElement);
  who.replaceChildren(...kids);
  if (hadFocus) who.querySelector('.close').focus(keep);   // the card was rebuilt under the keyboard: keep the focus in it
  return parts;
}

function jobOf(person) {
  if (person.parent === null) return 'A Claude session. This is the one you talk to.';
  const agent = agentOf(person.machine, person.role);
  return agent ? agent.about || 'No description yet.' : 'Not in your list of agents, so there is no description.';
}

function paintFace(parts, style) {
  const key = JSON.stringify(style);
  if (parts.faceKey === key) return;
  parts.faceKey = key;
  try { portrait(parts.face, style); } catch { parts.face.hidden = true; }                  // no 3D in this browser
}

function refreshCard() {
  const now = resolve();
  if (!now) { if (shown || !who.firstChild) who.replaceChildren(); shown = null; return; }
  if (!shown || shown.key !== now.key) shown = { key: now.key, parts: buildCard(now) };
  Object.assign(shown, now);
  const { parts } = shown;

  if (now.mode === 'person') {
    const p = now.person, figure = figureById.get(p.id), here = figure && !figure.leaving ? figure : null;
    const doing = stateOf(here, p), { job, over } = cardJob(p), busy = !over;
    parts.state.className = 'state ' + doing;
    set(parts.state, STATE_TEXT[doing] ?? doing);
    set(parts.title, nameOf(p));
    set(parts.where, many() ? (p.project ? `${p.project} on ${machineTitle(p.machine)}` : machineTitle(p.machine)) : p.project);
    set(parts.job, jobOf(p));
    set(parts.now, here ? describe(here) : `${p.role} is on the way in.`);
    parts.callField.hidden = p.state !== 'idle';
    set(parts.call, `Claude does it when there is work for them. Or ask: "Use ${p.role} to ..."`);
    parts.taskField.hidden = parts.stepsField.hidden = !job;
    set(parts.taskTitle, busy ? 'Task' : 'Last task');
    set(parts.stepsTitle, busy ? 'Last steps' : 'What they did');
    set(parts.task, job?.task || 'No task yet');
    paintSteps(parts.steps, job?.steps ?? []);
    selected.style = styleOf(p);                                                          // remembered for when they leave
    paintFace(parts, selected.style);
  } else if (now.mode === 'desk') {
    parts.state.className = 'state off';
    set(parts.state, NOBODY_IN);
    set(parts.title, 'claude');
    set(parts.where, machineText(now.machine));
    set(parts.note, 'A free office for a Claude session. The light goes on when you start Claude on this machine.');
    paintFace(parts, look({ parent: null, id: now.room, role: 'claude' }, null, savedOf(now.machine, 'claude')));
  } else {
    parts.state.className = 'state off';
    set(parts.state, 'Gone home');
    set(parts.title, now.name);
    set(parts.where, 'Not in the building');
    set(parts.note, `${now.name} has left the office.`);
    paintFace(parts, selected?.style ?? look({ parent: 'x', role: now.name }));
  }
}

// The last steps, with times by the server's clock. The list is only rebuilt when a text changes.
function paintSteps(list, steps) {
  const now = serverNow(), rows = steps.slice(0, STEPS_SHOWN).map((s) => [s.text, ago(s.at, now)]), signature = JSON.stringify(rows);
  if (list.signature === signature) return;
  list.signature = signature;
  const shownRows = rows.length ? rows : [['Nothing yet', '']];
  list.replaceChildren(...shownRows.map(([text, when]) => el('li', {}, el('span', { textContent: text }), el('time', { textContent: when }))));
}

// Escape closes the card first; with no card and no form open it gives the wheel back to the page around us.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || $('add').open || $('lookdlg').open) return;
  if (selected) closeCard(); else if (framed && document.documentElement.classList.contains('inside')) stepIn(false);
});

/* ---------- the lists of buttons ---------- */

const buttons = new Map();      // key -> button, so that a button stays the same element between updates

function buttonFor(key, color, onclick) {
  let button = buttons.get(key);
  if (!button) {
    button = el('button', { type: 'button', onclick }, el('i'), el('b'), el('span'));
    buttons.set(key, button);
  }
  if (button.shirt !== color) { button.shirt = color; button.firstChild.style.background = color; }   // an agent can get another color later
  return button;
}

// Puts the buttons into the two lists in this order. A button that is already in the right place is not
// touched, and one that has to move (also from one list to the other) keeps the keyboard focus. All
// buttons are put in place first and only then is what is left over taken out: a button on its way to
// the other list must not be removed from this one first (that would drop the focus).
function arrange(pairs) {
  for (const [list, wanted] of pairs) {
    wanted.forEach((button, index) => {
      if (list.children[index] === button) return;
      const hadFocus = document.activeElement === button;
      list.insertBefore(button, list.children[index] ?? null);
      if (hadFocus) button.focus(keep);
    });
  }
  for (const [list, wanted] of pairs) while (list.children.length > wanted.length) list.lastChild.remove();
}

function refreshLists() {
  const floors = crew.floor().floors, order = (machine) => floors.findIndex((f) => f.machine === machine);
  const sorted = [...data.people].sort((a, b) => order(a.machine) - order(b.machine) || (a.parent === null ? 0 : 1) - (b.parent === null ? 0 : 1) || a.role.localeCompare(b.role) || a.id.localeCompare(b.id));
  const atWork = [], onBreak = [], live = new Set();
  for (const p of sorted) {
    const key = 'person:' + p.id, figure = figureById.get(p.id), doing = stateOf(figure, p);
    live.add(key);
    const button = buttonFor(key, colorOf(styleOf(p).color), () => select({ kind: 'person', id: p.id, role: p.role }));
    set(button.querySelector('b'), nameOf(p));
    set(button.lastChild, [working(p) ? STATE_TEXT[doing] ?? doing : BREAK_PLACE[figure?.place] ?? 'Around the office', machineText(p.machine)].filter(Boolean).join(', '));
    button.setAttribute('aria-pressed', String(shown?.mode === 'person' && shown.person.id === p.id));
    (working(p) ? atWork : onBreak).push(button);
  }
  // A button that goes away while it has the keyboard: the focus goes to its neighbour, not to the top of the page.
  let lost = null;
  for (const [key, button] of buttons) {
    if (live.has(key)) continue;
    if (button === document.activeElement) lost = { list: button.parentElement, index: [...button.parentElement.children].indexOf(button) };
    button.remove();
    buttons.delete(key);
  }
  arrange([[$('people'), atWork], [$('onbreak'), onBreak]]);
  if (lost) {
    const near = lost.list.children[lost.index] ?? lost.list.children[lost.index - 1] ?? $('people').firstElementChild ?? $('onbreak').firstElementChild ?? $('addopen');
    near.focus(keep);
  }
}

const BREAK_PLACE = { office: 'At their desk', coffee: 'Coffee', files: 'Getting a book', lounge: 'Lounge', visit: 'Chatting', meeting: 'Meeting room', servers: 'Server room', you: 'At your desk', lift: 'Elevator', door: 'In the doorway' };

/* ---------- the page around it ---------- */

const plan0Height = () => crew.floor().height;

function refreshUi() {
  refreshCard();
  refreshLists();
  const busy = data.people.filter(working).length, all = data.people.length, resting = all - busy;
  set($('count'), all ? `${busy} at work, ${resting} on a break` : 'Nobody has reported in yet, and there are no agents on the list.');
  const nobody = !stage.classList.contains('flat') && plan0Height() === 0;
  $('empty').hidden = !nobody;
  set($('empty'), nobody ? 'The office is empty. Nobody has reported in yet, and there are no agents on the list.' : '');
  $('scene').setAttribute('aria-label', `3D office with a room for every agent. ${busy} at work, ${resting} on a break. The same people are listed as buttons. Arrow keys turn the office, plus and minus zoom.`);
}

/* ---------- the connection ---------- */

let connected = false, fitSize = -1;
const notice = $('notice');

function setConnected(value, text) {
  connected = value;
  notice.hidden = value;
  if (!value) set(notice, text);
  $('view').classList.toggle('stale', !value);
}

function listen() {
  const source = new EventSource('api/stream');
  source.onmessage = (event) => {
    let news;
    try { news = JSON.parse(event.data); } catch { return; }
    if (!Array.isArray(news.people) || typeof news.teams !== 'object' || news.teams === null) return;
    const looks = typeof news.looks === 'object' && news.looks !== null && !Array.isArray(news.looks) ? news.looks : {};      // an older server has none: nobody has a saved look
    const first = data.people.length === 0;
    try { data = { now: Number(news.now) || 0, people: staff.everyone(news), teams: news.teams, looks }; } catch (error) { console.error(error); return; }   // news in a shape we don't know: ignore it
    receivedAt = performance.now();
    // The number of columns follows the size of the team, not the visitors who come and go: those must not move everybody.
    const size = Object.values(data.teams).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
    if (first || size !== fitSize) { fitSize = size; fitColumns(); }
    crew.update(data, Date.now());
    figureById = new Map(crew.figures().map((f) => [f.id, f]));
    if (!connected) setConnected(true);
    if (!document.hidden) refreshUi();
  };
  source.onerror = () => {
    setConnected(false, 'Lost the connection to the office. Reconnecting... What you see may be old.');
    if (source.readyState === EventSource.CLOSED) { source.close(); setTimeout(listen, 3000); }   // the browser gave up: try again ourselves
  };
}

/* ---------- the loop ---------- */

let lastRefresh = 0, lastDrawn = 0, inSight = true;
new IntersectionObserver((entries) => { inSight = entries.at(-1).isIntersecting; }).observe($('stage'));      // also works inside another page

let worldFailures = 0;

function loop(time) {
  requestAnimationFrame(loop);
  if (document.hidden || time - lastDrawn < (!inSight ? 400 : crew.still ? 100 : 14)) return;   // out of sight only the lists and the card go on, and 60 pictures a second are enough
  lastDrawn = time;
  crew.step(Date.now());
  const figures = crew.figures(), plan = crew.floor();
  figureById = new Map(figures.map((f) => [f.id, f]));
  if (world && inSight && worldFailures < 3) {
    try {
      if (plan.height > 0) {                                  // place() needs a plan with at least one floor
        const teamsText = JSON.stringify(data.teams) + JSON.stringify(data.looks) + new Date().getMonth();      // a saved look is part of it: the wall and the rug follow the jumper
        if (plan !== builtPlan || teamsText !== builtTeams) { world.build(plan, tintOf); builtPlan = plan; builtTeams = teamsText; }
        world.render(figures, view, time / 1000);
      } else if (builtPlan) {                                  // everybody has gone: the old building goes with them
        world.empty();
        builtPlan = null;
        builtTeams = '';
      }
      worldFailures = 0;
    } catch (error) {
      console.error(error);
      if (++worldFailures >= 3) say('The 3D picture stopped working. The lists, the card and the form still work. Reload the page to try again.');
    }
  }
  if (time - lastRefresh > 400) { lastRefresh = time; refreshUi(); }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshUi(); });

/* ---------- adding an agent ---------- */

const form = $('addform'), dialog = $('add');
const FORM_COLORS = Object.keys(COLORS).filter((c) => c !== 'clay');
const chosen = (name) => form.querySelector(`input[name="${name}"]:checked`).value;
const HINTS = { namehint: 'Small letters, numbers and dashes.', jobhint: 'Claude uses this to decide when to call them in.' };

// The groups of choices that the two forms share. `swatch`: a list of colors to show next to the name; `labels`: a list of names.
const GROUPS = {
  color: { legend: 'Jumper', list: COLORS, swatch: true },
  hat: { legend: 'Wears', list: HATS, labels: HATS },
  cut: { legend: 'Hair', list: CUTS, labels: CUTS },
  hair: { legend: 'Hair color', list: HAIR, swatch: true },
  skin: { legend: 'Skin', list: SKIN, swatch: true },
};

// The radio buttons of one group, as chips. `prefix` keeps the ids of the two forms apart; `skip`: names not to offer.
function chipsOf(key, prefix, checked, skip = []) {
  const { list, swatch, labels } = GROUPS[key];
  return Object.keys(list).filter((name) => !skip.includes(name)).map((name) => {
    const parts = [el('input', { type: 'radio', name: prefix + key, id: `${prefix}${key}-${name}`, value: name, checked: name === checked })];
    if (swatch) { const dot = el('i'); dot.style.background = list[name]; parts.push(dot); }
    return el('label', {}, ...parts, labelOf(name, labels));
  });
}

$('colors').append(...chipsOf('color', '', 'red', ['clay']));
$('hats').append(...chipsOf('hat', '', 'none'));

// The face in the form looks the way the real agent will look: color and hat from the form, hair and skin from the name.
function paintFormFace() {
  const name = tidyName($('newname').value) || 'x', canvas = $('newface');
  try { portrait(canvas, look({ parent: 'x', role: name }, { color: chosen('color'), hat: chosen('hat') })); canvas.hidden = false; } catch { canvas.hidden = true; }
}

function hint(id, text, bad = false) {
  const small = $(id);
  small.className = bad ? 'bad' : '';
  small.textContent = text || HINTS[id];
  $(id === 'namehint' ? 'newname' : 'newjob').setAttribute('aria-invalid', String(bad));
}

const takenNames = () => teamOf(crew.floor().main).map((a) => a.name);      // the names of the main floor's team, as the agent files spell them
const formValues = () => ({ name: $('newname').value, job: $('newjob').value, edits: chosen('may') === 'edit', model: $('newmodel').value, color: chosen('color'), hat: chosen('hat') });

function openForm() {
  showPane('form');
  paintFormFace();
  dialog.showModal();
  $('newname').focus(keep);
}

function showPane(which) {
  form.hidden = which !== 'form';
  $('addresult').hidden = which !== 'result';
}

$('addopen').onclick = openForm;
$('addcancel').onclick = () => dialog.close();
dialog.addEventListener('close', () => showPane('form'));

form.addEventListener('input', (event) => {
  paintFormFace();
  if (event.target.id === 'newname') {
    const clean = tidyName(event.target.value);
    hint('namehint', clean && clean !== event.target.value ? `The file will be called ${clean}.md` : '');
  }
  if (event.target.id === 'newjob') hint('jobhint', '');
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const values = formValues(), found = check(values, takenNames());
  hint('namehint', found.name, Boolean(found.name));
  hint('jobhint', found.job, Boolean(found.job));
  if (found.name || found.job) {
    // The one focus() that may scroll: the dialog scrolls to the field, and then to its message under it, so that both are in sight.
    $(found.name ? 'newname' : 'newjob').focus();
    $(found.name ? 'namehint' : 'jobhint').scrollIntoView({ block: 'nearest' });
    return;
  }
  set($('asktext'), request(values));
  set($('copystatus'), '');
  showPane('result');
  selectAsk();
  $('copyask').focus(keep);
});

// The text of the request is selected, so that Ctrl+C works even if the copy button doesn't.
// The text has to be inside the open dialog: in a modal dialog nothing outside it can be selected.
function selectAsk() {
  const range = document.createRange();
  range.selectNodeContents($('asktext'));
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// navigator.clipboard only exists on https, and this page is plain http. The old way works on both:
// select the text, then ask the browser to copy the selection.
$('copyask').onclick = () => {
  selectAsk();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  set($('copystatus'), copied ? 'Copied. Paste it into the homelab chat in the Claude app.' : 'Could not copy by itself. The text is selected: press Ctrl+C.');
};
$('resultback').onclick = () => { showPane('form'); $('newname').focus(keep); };
$('resultdone').onclick = () => { form.reset(); hint('namehint', ''); hint('jobhint', ''); dialog.close(); };

/* ---------- changing how somebody looks ---------- */

const lookForm = $('lookform'), lookDialog = $('lookdlg'), lookMessage = $('lookmsg');
const LOOK_KEYS = Object.keys(GROUPS);
let subject = null;        // who the open form is for: { machine, name, def }. Copied when it opened: news that comes in meanwhile changes nothing here
const UNSURE = 'The office did not answer, so it may not be saved. Try again.';
let sending = null;        // the request on its way, so that a second tap does nothing

$('lookchoices').append(...LOOK_KEYS.map((key) => el('fieldset', {}, el('legend', { textContent: GROUPS[key].legend }), el('div', { className: 'chips' }, ...chipsOf(key, 'look-', null)))));

const picked = () => Object.fromEntries(LOOK_KEYS.map((key) => [key, lookForm.querySelector(`input[name="look-${key}"]:checked`)?.value]));

// Puts the choices to a look. A word that isn't on the list (an agent file with a color we don't have) checks the first one.
function setChoices(style) {
  for (const key of LOOK_KEYS) {
    const radios = [...lookForm.querySelectorAll(`input[name="look-${key}"]`)];
    (radios.find((r) => r.value === style[key]) ?? radios[0]).checked = true;
  }
}

function paintLookFace() {
  const canvas = $('lookface');
  try { portrait(canvas, picked()); canvas.hidden = false; } catch { canvas.hidden = true; }
}

function tell(text, bad = false) { lookMessage.className = bad ? 'lookmsg bad' : 'lookmsg'; set(lookMessage, text); }

function openLook() {
  const now = shown;
  if (!now || now.mode === 'gone') return;
  const person = now.mode === 'person' ? now.person : null;
  const machine = person ? person.machine : now.machine, name = person ? person.role : 'claude';
  const session = { parent: null, id: now.room, role: 'claude' };
  subject = { machine, name, def: person ? defaultOf(person) : look(session) };
  set($('looktitle'), `Change look: ${name}`);
  set($('lookwho'), name === 'claude' ? 'This look is for every Claude session on this machine.' : `This look is for everyone called ${name}.`);
  setChoices(person ? styleOf(person) : look(session, null, savedOf(machine, 'claude')));
  tell('');
  paintLookFace();
  lookDialog.showModal();
  (lookForm.querySelector('input[name="look-color"]:checked') ?? lookForm.querySelector('input')).focus(keep);
}

lookForm.addEventListener('input', () => { paintLookFace(); if (!sending) tell(''); });
$('lookdefault').onclick = () => { if (!subject) return; setChoices(subject.def); paintLookFace(); tell(''); };
$('lookcancel').onclick = () => lookDialog.close();
// Cancel, Escape and a saved look all end here: the keyboard goes back to the button that opened the form.
lookDialog.addEventListener('close', () => {
  sending?.abort();
  subject = null;
  tell('');
  (who.querySelector('.change') ?? who.querySelector('.close') ?? $('addopen')).focus(keep);
});

// Keeps the saved look in what we know at once, so that the card shows it before the next news does.
function remember(machine, name, saved) {
  const mine = Object.entries(Object.hasOwn(data.looks, machine) ? data.looks[machine] : {}).filter(([other]) => other !== name);
  if (saved) mine.push([name, saved]);
  const others = Object.entries(data.looks).filter(([other]) => other !== machine);
  if (mine.length) others.push([machine, Object.fromEntries(mine)]);
  data = { ...data, looks: Object.fromEntries(others) };
}

lookForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sending || !subject) return;
  const { machine, name, def } = subject, choice = picked(), saved = sameLook(choice, def) ? null : choice;
  const controller = new AbortController(), giveUp = setTimeout(() => { controller.timedOut = true; controller.abort(); }, 15000);
  sending = controller;
  $('looksave').setAttribute('aria-disabled', 'true');           // not "disabled": that would take the keyboard away from the button
  tell('Saving...');
  let problem = '';
  try {
    const answer = await fetch('api/look', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machine, name, look: saved }), signal: controller.signal });
    if (answer.status === 204) {
      remember(machine, name, saved);
      lookDialog.close();
      refreshUi();
      return;
    }
    problem = answer.status === 404 ? `${name} is not in the office any more. Nothing was saved.`
      : answer.status === 413 || answer.status === 422 ? 'The office did not accept this look. Nothing was saved. Reload the page and try again.'
      : answer.status === 503 ? 'The office could not save it. Nothing was changed. Try again.'
      : UNSURE;                                                          // 502, 504, ...: the office may have saved it
  } catch {
    if (controller.signal.aborted && !controller.timedOut) return;       // the form was closed meanwhile
    problem = UNSURE;
  } finally {
    clearTimeout(giveUp);
    if (sending === controller) sending = null;
    $('looksave').removeAttribute('aria-disabled');
  }
  if (lookDialog.open) tell(problem, true);
});

/* ---------- go ---------- */

setConnected(false, 'Connecting to the office...');
refreshUi();
startWorld();
requestAnimationFrame(loop);
listen();

export { crew, world };     // for trying things out in the browser console
