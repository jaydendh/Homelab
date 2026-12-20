// Draws the progress dashboard from /dashboard.json.
//
// Two rules that shape this file:
// 1. Every name in the JSON is untrusted text. It only ever goes onto the page with
//    textContent, never as HTML, so a name that looks like HTML is shown as plain text.
// 2. The page's security policy forbids style attributes in the markup. Sizes are set
//    from here with element.style, which the policy allows.
'use strict';

const SLOW_MS = 5 * 60 * 1000;   // how often to ask while all is well
const QUICK_MS = 30 * 1000;      // how often to ask while there are no numbers or no answer
const REQUEST_MS = 15 * 1000;    // how long one request may take before it counts as no answer
const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TIME_FORMAT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

const root = document.getElementById('root');

// ---------- small helpers ----------

// Makes an HTML element, with an optional class and text.
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Makes an SVG element. Attribute values are numbers or fixed words, never names.
function svgEl(tag, attrs, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const key of Object.keys(attrs || {})) node.setAttribute(key, String(attrs[key]));
  if (parent) parent.append(node);
  return node;
}

function svgText(parent, attrs, text) {
  const node = svgEl('text', attrs, parent);
  node.textContent = text;
  return node;
}

// A number from the JSON, or 0 if it is not a usable number.
function num(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function plural(count, one, many) {
  return count + ' ' + (count === 1 ? one : many);
}

// "2026-12-14" -> "Dec 14". Built from the parts: new Date("2026-12-14") would be read as UTC
// and could show the day before in some time zones.
function dayLabel(start) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(start));
  if (!parts) return '';
  const month = MONTHS[Number(parts[2]) - 1];
  return month ? month + ' ' + Number(parts[3]) : '';
}

// A moment in the viewer's own time: "6:10 AM", with the date in front if it is not today.
function whenLabel(ms) {
  const date = new Date(ms);
  const time = TIME_FORMAT.format(date);
  if (date.toDateString() === new Date().toDateString()) return time;
  return MONTHS[date.getMonth()] + ' ' + date.getDate() + ' at ' + time;
}

// ---------- reading the answer ----------

// Turns the JSON into a clean object, or null if it does not look like an answer at all.
function readAnswer(json) {
  if (!json || typeof json !== 'object' || !('data' in json)) return null;
  const error = typeof json.error === 'string' ? json.error : null;
  const readAt = Number.isFinite(json.read_at) ? json.read_at * 1000 : null;
  if (json.data === null) return { error, readAt, data: null };
  const d = json.data;
  if (typeof d !== 'object' || !Array.isArray(d.weeks) || !Array.isArray(d.areas)) return null;
  const nearly = d.nearly && typeof d.nearly === 'object'
    ? { name: String(d.nearly.name), left: num(d.nearly.left) } : null;
  return {
    error,
    readAt,
    data: {
      done: num(d.done),
      total: num(d.total),
      percent: num(d.percent),
      sectionsDone: num(d.sections_done),
      sectionsTotal: num(d.sections_total),
      nearly,
      weeks: d.weeks.map((w) => ({ label: dayLabel(w && w.start), finished: num(w && w.finished), done: num(w && w.done) })),
      areas: d.areas.map((a) => ({
        name: String(a && a.name),
        done: num(a && a.done),
        total: num(a && a.total),
        week: a && Number.isFinite(a.week) ? a.week : null,
        sections: Array.isArray(a && a.sections)
          ? a.sections.map((s) => ({ name: String(s && s.name), done: num(s && s.done), total: num(s && s.total) }))
          : [],
      })),
    },
  };
}

// ---------- the sentences ----------

function thisWeekText(weeks) {
  const thisWeek = weeks[weeks.length - 1].finished;
  const last = weeks.length > 1 ? weeks[weeks.length - 2].finished : null;
  if (last === null) return thisWeek === 0 ? 'None yet' : thisWeek + ' finished';
  if (thisWeek === 0) return last === 0 ? 'None yet' : 'None yet, ' + last + ' last week';
  if (thisWeek > last) return thisWeek + ' finished, ' + (thisWeek - last) + ' more than last week';
  return thisWeek + ' finished, ' + last + ' last week';
}

function areaLine(area) {
  if (area.done === area.total) return '\u2713 All finished';
  if (area.week === null) return 'New this week';
  return area.week === 0 ? 'None this week' : area.week + ' this week';
}

// The yellow note for numbers that are older than they should be.
function oldNumbersNote(error, readAt) {
  const since = readAt === null ? '' : ' since ' + whenLabel(readAt);
  const then = readAt === null ? 'These numbers are old.' : 'These are the numbers from then.';
  if (error === 'GitHub refused the key') {
    return 'GitHub has refused the key' + since + '. ' + then + ' The README says how to replace it.';
  }
  if (error === 'the roadmap was not found') {
    return "The roadmap can't be found on GitHub" + since + '. ' + then;
  }
  if (error === "GitHub can't be read") {
    return "GitHub can't be read" + since + '. ' + then;
  }
  return "The numbers couldn't be updated" + since + '. ' + then;
}

// ---------- pieces of the page ----------

function note(text) {
  const box = make('div', 'warn');
  box.setAttribute('role', 'status');
  const mark = make('b', '', '!');
  mark.setAttribute('aria-hidden', 'true');
  box.append(mark, make('p', '', text));
  return box;
}

// A panel that stands in for the whole dashboard.
function messagePanel(title, text) {
  const box = make('div', 'wait');
  box.append(make('strong', '', title));
  if (text) box.append(make('p', '', text));
  return box;
}

// A bar that is `done` of `total` full. The width is set here because style attributes are not allowed.
function bar(done, total) {
  const outer = make('div', 'bar');
  const fill = make('i');
  const share = total > 0 ? Math.min(100, (done * 100) / total) : 0;
  fill.style.width = share + '%';
  outer.append(fill);
  return outer;
}

function panel(width) {
  return make('section', 'pan ' + width);
}

function overallPanel(data) {
  const box = panel('s4');
  box.append(make('h2', 'sr', 'Overall'));
  box.append(make('div', 'big', String(data.done)));
  box.append(make('p', '', 'of ' + data.total + ' tasks finished (' + data.percent + '%)'));
  box.append(bar(data.done, data.total));

  const facts = make('ul', 'facts');
  const addFact = (label, value) => {
    const row = make('li');
    row.append(make('span', '', label), make('b', 'name', value));
    facts.append(row);
  };
  addFact('This week', thisWeekText(data.weeks));
  addFact('Sections finished', data.sectionsDone + ' of ' + data.sectionsTotal);
  if (data.nearly) addFact('Nearly done', data.nearly.name + ', ' + plural(data.nearly.left, 'task', 'tasks') + ' left');
  box.append(facts);
  return box;
}

function numbersTable(weeks) {
  const details = make('details', 'plain');
  details.dataset.keep = 'table';
  details.append(make('summary', '', 'Show the numbers'));
  const table = make('table');
  const head = make('tr');
  for (const title of ['Week of', 'That week', 'So far']) head.append(make('th', '', title));
  const thead = make('thead');
  thead.append(head);
  table.append(thead);
  const body = make('tbody');
  for (const week of weeks) {
    const row = make('tr');
    row.append(make('td', '', week.label), make('td', '', String(week.finished)), make('td', '', String(week.done)));
    body.append(row);
  }
  table.append(body);
  details.append(table);
  return details;
}

function lineChartPanel(data, charts) {
  const box = panel('s8');
  const count = data.weeks.length;
  box.append(make('h2', '', count === 1 ? 'Finished tasks, this week' : 'Finished tasks, last ' + count + ' weeks'));
  const chart = make('div', 'chart line');
  box.append(chart, numbersTable(data.weeks));
  charts.push({ box: chart, kind: 'line', weeks: data.weeks });
  return box;
}

function columnsPanel(data, charts) {
  const box = panel('s4');
  box.append(make('h2', '', 'Finished each week'));
  const chart = make('div', 'chart cols');
  box.append(chart);
  charts.push({ box: chart, kind: 'cols', weeks: data.weeks });
  return box;
}

function areaRow(area, index) {
  const details = make('details', 'area');
  details.dataset.keep = 'area:' + index + ':' + area.name;
  const summary = make('summary');
  const title = make('span', 'name', area.name);
  title.append(make('small', '', areaLine(area)));
  summary.append(title, bar(area.done, area.total), make('b', '', area.done + ' of ' + area.total));
  details.append(summary);

  const list = make('div', 'secs');
  for (const section of area.sections) {
    const row = make('div', 'sec');
    row.append(make('span', 'name', section.name), bar(section.done, section.total), make('b', '', section.done + ' of ' + section.total));
    list.append(row);
  }
  details.append(list);
  return details;
}

function areasPanel(data) {
  const box = panel('s8');
  box.append(make('h2', '', 'By area'));
  data.areas.forEach((area, index) => box.append(areaRow(area, index)));
  return box;
}

function dashboard(data, charts) {
  const dash = make('div', 'dash');
  dash.append(overallPanel(data));
  dash.append(lineChartPanel(data, charts));
  dash.append(areasPanel(data));
  dash.append(columnsPanel(data, charts));
  return dash;
}

// ---------- charts ----------

// The axis top and step: the smallest of 1, 2, 4, 5, 10 times a power of ten
// that reaches the largest value in at most 3 steps. All zeros give an axis up to 1.
function niceAxis(max) {
  if (max <= 0) return { top: 1, step: 1 };
  for (let power = 1; ; power *= 10) {
    for (const multiple of [1, 2, 4, 5]) {
      const step = multiple * power;
      if (Math.ceil(max / step) <= 3) return { top: Math.ceil(max / step) * step, step };
    }
  }
}

// Which points get a date under them. Every week if there is room for all (about 80 pixels
// each), otherwise as many as fit, evenly spaced and counted back from the last one.
function labelIndexes(count, room) {
  if (count === 1 || room / count >= 80) return [...Array(count).keys()];
  const fit = Math.max(2, Math.min(count, Math.floor(room / 140)));
  const stride = Math.ceil((count - 1) / (fit - 1));
  const picked = [];
  for (let i = count - 1; i >= 0; i -= stride) picked.push(i);
  return picked;
}

// The chart that is showing a tooltip with the pointer, so a touch elsewhere can close it.
let touchedChart = null;

function drawChart(chart) {
  const { box, kind, weeks } = chart;
  const width = Math.floor(box.clientWidth);
  if (width < 80) return;                       // hidden or not laid out yet
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren();
  box.dataset.width = String(width);

  const isLine = kind === 'line';
  const values = weeks.map((w) => (isLine ? w.done : w.finished));
  const count = values.length;
  const last = values[count - 1];
  const axis = niceAxis(Math.max(...values));
  const height = isLine ? 250 : 272;
  const top = 24;
  const bottom = 26;
  const left = 14 + 8 * String(axis.top).length;       // room for the axis numbers
  const right = isLine ? 16 + 9 * String(last).length : 4;   // room for the number after the last point
  const plot = width - left - right;
  const slot = plot / count;
  const y = (v) => height - bottom - ((height - bottom - top) * v) / axis.top;
  const x = isLine
    ? (i) => (count === 1 ? left + plot / 2 : left + (plot * i) / (count - 1))
    : (i) => left + slot * (i + 0.5);
  const colWidth = Math.min(24, slot - 3);

  const label = isLine
    ? (count === 1
      ? 'Finished tasks: ' + last + ' so far, in the week of ' + weeks[0].label
      : 'Finished tasks grew from ' + values[0] + ' in the week of ' + weeks[0].label + ' to ' + last + ' in the week of ' + weeks[count - 1].label)
    : 'Finished per week, from ' + weeks[0].label + ' to ' + weeks[count - 1].label + ': ' + values.join(', ');

  const svg = svgEl('svg', {
    width, height, viewBox: '0 0 ' + width + ' ' + height, tabindex: 0, role: 'img',
    'aria-label': label + (count > 1 ? '. Arrow keys move through the weeks.' : '.'),
  });

  // Grid lines with their numbers.
  for (let v = 0; v <= axis.top; v += axis.step) {
    svgEl('line', { x1: left, x2: width - right, y1: y(v), y2: y(v), stroke: '#3d4a5f' }, svg);
    svgText(svg, { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, String(v));
  }

  // The marks.
  let hair = null;
  let dot = null;
  const columns = [];
  if (isLine) {
    const points = values.map((v, i) => x(i) + ',' + y(v)).join(' ');
    if (count > 1) {
      svgEl('polygon', { points: x(0) + ',' + y(0) + ' ' + points + ' ' + x(count - 1) + ',' + y(0), fill: 'var(--mark)', opacity: 0.12 }, svg);
      svgEl('polyline', { points, fill: 'none', stroke: 'var(--mark)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    }
    hair = svgEl('line', { y1: top, y2: y(0), stroke: '#94a3b8', visibility: 'hidden' }, svg);
    dot = svgEl('circle', { cx: x(count - 1), cy: y(last), r: 5, fill: 'var(--mark)', stroke: '#2a3547', 'stroke-width': 2 }, svg);
    svgText(svg, { class: 'v', x: x(count - 1) + 9, y: y(last) + 5 }, String(last));
  } else {
    values.forEach((v, i) => {
      const rise = y(0) - y(v);
      if (rise <= 0) { columns.push(null); return; }   // nothing to draw for 0
      const a = x(i) - colWidth / 2;
      const c = y(v);
      const q = Math.min(4, colWidth / 2, rise);
      const path = svgEl('path', {
        d: 'M' + a + ',' + y(0) + 'V' + (c + q) + 'Q' + a + ',' + c + ' ' + (a + q) + ',' + c + 'H' + (a + colWidth - q) +
          'Q' + (a + colWidth) + ',' + c + ' ' + (a + colWidth) + ',' + (c + q) + 'V' + y(0) + 'Z',
        fill: 'var(--mark)',
      }, svg);
      columns.push(path);
    });
    svgText(svg, { class: 'v', x: x(count - 1), y: y(last) - 7, 'text-anchor': 'middle' }, String(last));
  }

  // Dates under the chart, each centered under its column or point.
  const dates = labelIndexes(count, plot).map((i) => svgText(svg, { x: x(i), y: height - 6, 'text-anchor': 'middle' }, weeks[i].label));
  box.append(svg);
  // Only where a date would leave the picture, move it just far enough to stay inside.
  for (const date of dates) {
    const half = date.getBBox().width / 2;
    const middle = Number(date.getAttribute('x'));
    date.setAttribute('x', Math.max(half, Math.min(width - half, middle)));
  }

  // Tooltip, by pointer and by keyboard.
  let at = count - 1;
  const show = (i) => {
    at = i;
    let tip = box.querySelector('.tip');
    if (!tip) { tip = make('div', 'tip'); box.append(tip); }
    const week = weeks[i];
    tip.replaceChildren(
      make('b', '', isLine ? week.done + ' finished so far' : week.finished + ' finished'),
      document.createTextNode(isLine ? week.finished + ' in the week of ' + week.label : 'Week of ' + week.label),
    );
    tip.style.left = Math.max(0, Math.min(x(i) + 12, width - tip.offsetWidth)) + 'px';
    if (isLine) {
      hair.setAttribute('x1', x(i));
      hair.setAttribute('x2', x(i));
      hair.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', x(i));
      dot.setAttribute('cy', y(values[i]));
    } else {
      svg.classList.add('hot');
      columns.forEach((c, k) => { if (c) c.classList.toggle('on', k === i); });
    }
  };
  const hide = () => {
    const tip = box.querySelector('.tip');
    if (tip) tip.remove();
    if (touchedChart === hide) touchedChart = null;
    if (isLine) {
      hair.setAttribute('visibility', 'hidden');
      dot.setAttribute('cx', x(count - 1));
      dot.setAttribute('cy', y(last));
    } else {
      svg.classList.remove('hot');
    }
  };
  const indexAt = (px) => {
    const raw = isLine ? (count === 1 ? 0 : Math.round((px - left) / (plot / (count - 1)))) : Math.floor((px - left) / slot);
    return Math.max(0, Math.min(count - 1, raw));
  };
  const onPointer = (event) => {
    show(indexAt(event.clientX - svg.getBoundingClientRect().left));
    if (event.pointerType !== 'mouse') {          // a touch has no "leave": close it on the next touch elsewhere
      if (touchedChart && touchedChart !== hide) touchedChart();
      touchedChart = hide;
    }
  };
  svg.addEventListener('pointermove', onPointer);
  svg.addEventListener('pointerdown', onPointer);
  svg.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') hide(); });
  svg.addEventListener('blur', hide);
  svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) show(at); });
  svg.addEventListener('keydown', (event) => {
    const moves = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: count - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    show(Math.max(0, Math.min(count - 1, moves[event.key])));
  });
  if (hadFocus) svg.focus();
}

document.addEventListener('pointerdown', (event) => {
  if (touchedChart && !event.target.closest('.chart')) touchedChart();
});

// Draws the charts again when their width changes, for example when the frame is resized.
const resizeWatcher = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const chart = currentCharts.find((c) => c.box === entry.target);
    if (chart && chart.box.dataset.width !== String(Math.floor(chart.box.clientWidth))) drawChart(chart);
  }
});
let currentCharts = [];

// ---------- putting it together ----------

// What is open now, so a redraw can open the same things again.
function openKeys() {
  return new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.keep));
}

function focusKey() {
  const active = document.activeElement;
  const summary = active && active.tagName === 'SUMMARY' ? active.parentElement : null;
  return summary ? summary.dataset.keep : null;
}

// Draws the whole page for what we know now.
function render(answer, offline) {
  const wasOpen = openKeys();
  const focused = focusKey();
  const charts = [];
  const parts = [];

  if (offline && answer && answer.data) {   // without numbers the panel below says it
    const since = answer.readAt === null ? '' : ' These are the numbers from ' + whenLabel(answer.readAt) + '.';
    parts.push(note("The counting program doesn't answer right now." + since));
  }
  if (!answer) {
    parts.push(messagePanel("The numbers can't be loaded", "The counting program doesn't answer. This page tries again every 30 seconds."));
  } else if (answer.data === null) {
    parts.push(panelForMissingNumbers(answer.error));
  } else {
    if (answer.error !== null) parts.push(note(oldNumbersNote(answer.error, answer.readAt)));
    if (answer.data.total === 0 || answer.data.weeks.length === 0) {
      parts.push(messagePanel('No tasks yet', 'Once your roadmap has tasks, this page shows them.'));
    } else {
      parts.push(dashboard(answer.data, charts));
    }
  }

  root.replaceChildren(...parts);
  for (const details of root.querySelectorAll('details')) {
    if (wasOpen.has(details.dataset.keep)) details.open = true;
  }
  if (focused) {
    const again = [...root.querySelectorAll('details')].find((d) => d.dataset.keep === focused);
    if (again) again.querySelector('summary').focus();
  }

  currentCharts = charts;
  resizeWatcher.disconnect();
  for (const chart of charts) {
    drawChart(chart);
    resizeWatcher.observe(chart.box);
  }
}

function panelForMissingNumbers(error) {
  if (error === 'no key yet') {
    return messagePanel('Waiting for your GitHub key', 'Once you have made it with the steps in the README, this page fills itself within two minutes.');
  }
  if (error === 'not read yet') return messagePanel('Reading your roadmap\u2026');
  const reason = error ? error.charAt(0).toUpperCase() + error.slice(1) + '.' : '';
  const hint = error === 'GitHub refused the key' ? ' The README says how to replace it.' : '';
  return messagePanel("Your roadmap can't be read", reason + hint);
}

// ---------- asking for the numbers ----------

let answer = null;          // the last good answer
let offline = false;        // the last request failed
let asking = false;         // never two requests at once
let timer = 0;
let lastDrawn = '';

function show() {
  // Only draw again if something we show has changed. read_at is shown only in a note, so it
  // only counts when there is one: otherwise every check would redraw and drop a chart's focus.
  // The day is part of the key because the note says "6:10 AM" or "Dec 18 at 6:10 AM".
  const noted = answer && (offline || answer.error !== null);
  const shown = answer && { ...answer, readAt: noted ? answer.readAt : 0 };
  const key = JSON.stringify([shown, offline, new Date().toDateString()]);
  if (key === lastDrawn) return;
  lastDrawn = key;
  render(answer, offline);
}

function nextDelay() {
  const noNumbers = !answer || answer.data === null;   // a fixed Secret should show within minutes
  return offline || noNumbers ? QUICK_MS : SLOW_MS;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => { if (!document.hidden) ask(); }, nextDelay());
}

async function ask() {
  if (asking) return;
  asking = true;
  clearTimeout(timer);
  try {
    // The limit covers the body too: a server that stops halfway counts as "doesn't answer".
    const response = await fetch('/dashboard.json', { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_MS) });
    if (response.status !== 200) throw new Error('status ' + response.status);
    const parsed = readAnswer(await response.json());
    if (!parsed) throw new Error('not an answer');
    answer = parsed;
    offline = false;
  } catch (problem) {
    offline = true;               // keep the numbers we have
  } finally {
    asking = false;
  }
  show();
  schedule();
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) ask(); });
ask();
