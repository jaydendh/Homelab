// The Dashboard: which graphs there are, and when to ask for them. They are only asked while
// the tab is open; the program answers from what it keeps when others ask the same.
import { bytes, chart, COLOURS, cores, degrees, latest, percent, plain, REST, spark, speed } from "./charts.js";
import { coreMap, ill, podMap } from "./cells.js";
import { $, $$, ago, bar, fill, get, html, plural, row } from "./dom.js";

const EVERY = { "15m": 15000, "1h": 15000, "6h": 60000, "24h": 60000, "7d": 60000 };
const PLACES = ["k3s", "proxmox", "vps"];
let status = null, range = "1h", node = null, by = "memory", chosen = null;
let cluster = null, pods = null, pod = null, at = 0, run = 0;
const inside = {}; // machine id -> its graphs
const [BLUE, ORANGE, AQUA, YELLOW] = COLOURS;

const open = () => !$("#dashboard").hidden;
const machinesOf = (place) => status?.machines.filter((m) => m.place === place) ?? [];
const looked = (place) => (place === "k3s" ? machinesOf(place).find((m) => m.id === node) ?? machinesOf(place)[0] : machinesOf(place)[0]);

// A namespace keeps its colour as long as it is in the graphs.
const worn = new Map();
function colours(names) {
  for (const n of worn.keys()) if (!names.includes(n)) worn.delete(n);
  for (const n of names) if (n !== "Other" && !worn.has(n)) worn.set(n, COLOURS.find((c) => ![...worn.values()].includes(c)) ?? REST);
}

// ---- what comes with /api/status ----

export function dashboard(now, health) {
  status = now;
  if (!status || !open()) return;
  fill($("#health2"), html`${health}`);
  const c = status.cluster;
  const lines = c ? [...c.trouble.slice(0, 5).map((t) => row(t.split("/")[1], t.split("/")[0])), ...c.alerts.slice(0, 5).map((a) => row(a.name, plural(a.count, "alert")))] : [];
  fill($("#trouble"), lines.length ? html`<ul class="more">${lines}</ul>` : "");
  const service = (id) => status.groups.flatMap((g) => g.services).find((s) => s.id === id);
  const link = (s) => (s.url ? html`<a href="${s.url}">${s.name}</a>` : s.name);
  const word = (s) => (!s.checked ? "Not checked" : s.up == null ? "Asking" : s.up ? "Up" : "Down");
  fill($("#serves"), html`${row(link(service("setlist")), "Asks for a sign-in", "Not checked from the lab")}`);
  fill($("#guests"), html`${["truenas", "jellyfin", "ai"].map(service).map((s) => row(link(s), word(s), s.about))}`);
  const g = service("grafana");
  fill($("#grafana"), g.url ? html`<a class="link" href="${g.url}">All graphs in Grafana</a>` : "");
  chips();
  for (const place of PLACES) if (!inside[looked(place)?.id]) machine(place);
  if (!at) ask();
}

// ---- machines ----

function chips() {
  const chosenNode = looked("k3s")?.id;
  fill($(".chips"), html`${machinesOf("k3s").map((m) => html`<button data-id="${m.id}" aria-pressed="${String(m.id === chosenNode)}"><b>${m.name}</b><small>${m.role}</small>${spark(cluster?.machines[m.id], BLUE)}<span>${m.load ? html`Processor <b>${percent(m.load.cpu ?? 0)}</b> Memory <b>${percent(m.load.memory ?? 0)}</b>` : "Not measured"}</span></button>`)}`);
}

const GRAPHS = [
  ["cpu", "Processor, by kind of work"], ["cores", "Every core"], ["memory", "Memory"],
  ["net", "Network"], ["disk", "Disk speed"], ["stall", "Time that programs had to wait"],
  ["temperature", "Hottest sensor"], ["load", "Programs that want a core"], ["files", "Disk space"],
];
const has = {
  net: (d) => d.in || d.out, disk: (d) => d.read || d.write, stall: (d) => d.stall_cpu || d.stall_memory || d.stall_io,
  temperature: (d) => d.temperature, load: (d) => d.load1, files: (d) => d.files.length,
};

function machine(place) {
  const box = $(`.inside[data-place="${place}"]`), m = looked(place);
  if (!m) return;
  const d = inside[m.id];
  if (!m.load && !d) return fill(box, html`<h3>${m.name}<span>Not measured</span></h3><p class="sub">${place === "k3s" ? "Prometheus has no numbers for this machine." : "Its numbers do not reach Prometheus yet. The homepage's README tells how. All its graphs show up here by themselves after that."}</p>`);
  if (!d) return fill(box, html`<p class="sub">Asking for the graphs of ${m.name}</p>`);
  const shown = GRAPHS.filter(([key]) => !has[key] || has[key](d));
  const busiest = d.cores.reduce((a, c) => ((latest(c.values) ?? -1) > (a ? latest(a.values) ?? -1 : -1) ? c : a), null);
  const facts = [
    [d.uptime == null ? "–" : ago(d.uptime), "since its last start"], [busiest ? percent(latest(busiest.values) ?? 0) : "–", busiest ? `on its busiest core, cpu ${busiest.name}` : "busiest core"],
    [d.busy ? percent(latest(d.busy) ?? 0) : "–", "of the time its disk is busy"], [d.memory.total ? bytes(d.memory.total) : "–", "memory in total"],
  ];
  // the frame stays while numbers change, so that a graph pointed at is not replaced
  const frame = `${m.id} ${shown.map(([k]) => k)}`;
  if (box.dataset.frame !== frame || !box.querySelector(".deep")) {
    box.dataset.frame = frame;
    fill(box, html`<h3>${m.name}<span>${m.role}</span></h3><div class="nums facts"></div><div class="deep">${shown.map(([key, title]) => html`<section data-graph="${key}"><h4>${title}</h4><div class="chart" id="${m.id}-${key}"></div></section>`)}</div>`);
  }
  fill(box.querySelector(".facts"), html`${facts.map(([n, t]) => html`<div><b>${n}</b><span>${t}</span></div>`)}`);
  const at = (key) => box.querySelector(`[data-graph="${key}"] .chart`);
  const put = (key, more) => at(key) && chart(at(key), { data: d, label: GRAPHS.find((g) => g[0] === key)[1], ...more });
  const kinds = { apps: ["Apps", BLUE], system: ["System", ORANGE], "waiting for disk": ["Waiting for disk", AQUA], stolen: ["Taken by its host", YELLOW] };
  put("cpu", { kind: "stack", format: percent, floor: 10, series: d.cpu.map((s) => ({ name: kinds[s.name][0], colour: kinds[s.name][1], values: s.values })) });
  if (at("cores")) coreMap(at("cores"), d, d.cores);
  put("memory", { kind: "stack", format: bytes, top: d.memory.total, series: [{ name: "Used", colour: BLUE, values: d.memory.used ?? [] }, { name: "File cache", colour: AQUA, values: d.memory.cache ?? [] }] });
  put("net", { kind: "mirror", format: speed, floor: 1000, series: [{ name: "In", colour: BLUE, values: d.in ?? [] }, { name: "Out", colour: ORANGE, values: d.out ?? [] }] });
  put("disk", { kind: "mirror", format: speed, floor: 1000, series: [{ name: "Read", colour: BLUE, values: d.read ?? [] }, { name: "Written", colour: ORANGE, values: d.write ?? [] }] });
  put("stall", { format: percent, floor: 1, series: [{ name: "For a core", colour: BLUE, values: d.stall_cpu ?? [] }, { name: "For memory", colour: ORANGE, values: d.stall_memory ?? [] }, { name: "For the disk", colour: AQUA, values: d.stall_io ?? [] }] });
  put("temperature", { format: degrees, floor: 60, series: [{ name: "Temperature", colour: BLUE, values: d.temperature ?? [] }] });
  put("load", { format: plain, floor: 1, series: [{ name: "Last minute", colour: BLUE, values: d.load1 ?? [] }, { name: "Last 15 minutes", colour: ORANGE, values: d.load15 ?? [] }] });
  if (at("files")) fill(at("files"), html`${d.files.map((f) => html`<div class="file"><p><b title="${f.name}">${f.name}</b><span>${bytes(f.used)} of ${bytes(f.size)}</span></p>${bar("", (f.used / f.size) * 100)}</div>`)}`);
}

// ---- pods and namespaces ----

function map() {
  if (!pods) return fill($("#map"), html`<p class="sub">Asking for the pods</p>`);
  const sick = pods.filter(ill).length;
  $("#podcount").textContent = `${plural(pods.length, "pod")}${sick ? `, ${sick} with a problem` : ""}`;
  if (!pods.length) return fill($("#map"), html`<p class="sub">Prometheus knows no pods</p>`);
  if (!pods.some((p) => key(p) === chosen)) chosen = key(pods.reduce((a, p) => ((p.memory ?? 0) > (a.memory ?? 0) ? p : a)));
  podMap($("#map"), pods, by, chosen, (p) => {
    chosen = key(p);
    pod = null;
    map();
    onePod();
    askPod();
    $(`.atom[data-key="${CSS.escape(chosen)}"]`)?.focus();
  });
}
const key = (p) => `${p.namespace}/${p.pod}`;

function onePod() {
  const p = pods?.find((x) => key(x) === chosen), box = $("#pod");
  if (!p) return fill(box, "");
  if (box.dataset.key !== chosen || !box.querySelector(".chart")) {
    box.dataset.key = chosen;
    fill(box, html`<h3>${p.pod}</h3><p class="sub"></p><div class="nums facts"></div><div class="deep"><section><h4>Memory, by container</h4><div class="chart" id="podmemory"></div></section><section><h4>Processor cores, by container</h4><div class="chart" id="podcpu"></div></section><section><h4>Network</h4><div class="chart" id="podnet"></div></section></div>`);
  }
  box.children[1].textContent = `${p.namespace}${p.node ? ` on ${p.node}` : ""}, ${p.phase !== "Running" ? p.phase.toLowerCase() : p.ready ? "ready" : "running but not ready"}`;
  fill(box.querySelector(".facts"), html`${[[p.memory == null ? "–" : bytes(p.memory), p.limit ? `of ${bytes(p.limit)} allowed` : "memory, no limit"], [p.cpu == null ? "–" : cores(p.cpu), "processor cores"], [p.restarts, p.restarts === 1 ? "restart" : "restarts"]].map(([n, t]) => html`<div><b>${n}</b><span>${t}</span></div>`)}`);
  if (!pod || key(pod) !== chosen) return;
  const many = (list) => list.slice(0, COLOURS.length).map((s) => ({ ...s, colour: COLOURS[pod.memory.findIndex((c) => c.name === s.name)] ?? REST }));
  const small = { data: pod, height: 150 };
  chart($("#podmemory"), { ...small, kind: "stack", format: bytes, series: many(pod.memory), label: "Memory by container" });
  chart($("#podcpu"), { ...small, kind: "stack", format: cores, floor: 0.01, series: many(pod.cpu), label: "Processor by container" });
  chart($("#podnet"), { ...small, kind: "mirror", format: speed, floor: 1000, series: [{ name: "In", colour: BLUE, values: pod.in ?? [] }, { name: "Out", colour: ORANGE, values: pod.out ?? [] }], label: "Network" });
}

function spaces() {
  if (!cluster) return;
  colours([...new Set([...cluster.memory, ...cluster.cpu].map((s) => s.name))]);
  const dress = (list) => list.map((s) => ({ ...s, colour: worn.get(s.name) ?? REST }));
  chart($("#nsmemory"), { kind: "stack", data: cluster, format: bytes, series: dress(cluster.memory), label: "Memory by namespace", height: 230 });
  chart($("#nscpu"), { kind: "stack", data: cluster, format: cores, series: dress(cluster.cpu), label: "Processor cores by namespace", height: 230 });
}

// ---- asking ----

function draw() {
  if (!status || !open()) return;
  chips();
  map();
  onePod();
  spaces();
  PLACES.forEach(machine);
}

async function askPod() {
  const want = chosen, [namespace, name] = (want ?? "/").split("/"), when = range;
  if (!name) return;
  const answer = await get(`/api/graphs/pod?${new URLSearchParams({ namespace, pod: name, range: when })}`);
  if (answer && want === chosen && when === range) pod = answer;
  if (open()) onePod();
}

async function askMachine(place) {
  const m = looked(place), when = range;
  if (!m?.load) return true;
  const answer = await get(`/api/graphs/machine?${new URLSearchParams({ id: m.id, range: when })}`);
  if (when !== range) return true;
  if (answer) inside[m.id] = answer;
  if (open()) machine(place);
  return Boolean(answer);
}

async function ask() {
  const mine = ++run, when = range;
  at = Date.now();
  const got = await Promise.all([
    get(`/api/graphs/cluster?range=${when}`).then((a) => {
      if (a && when === range) { cluster = a; if (open()) spaces(), chips(); }
      return Boolean(a);
    }),
    get("/api/graphs/pods").then(async (a) => {
      if (a) pods = a;
      if (open()) map(), onePod();
      await askPod();
      return Boolean(a);
    }),
    ...PLACES.map(askMachine),
  ]);
  if (mine === run) $("#nograph").hidden = got.every(Boolean);
}

const press = (group, button) => { for (const b of $$(`${group} button`)) b.setAttribute("aria-pressed", String(b === button)); };

export function startDashboard() {
  for (const b of $$("#range button")) b.onclick = () => {
    range = b.dataset.range;
    press("#range", b);
    ask();
  };
  for (const b of $$("#paint button")) b.onclick = () => {
    by = b.dataset.by;
    press("#paint", b);
    map();
  };
  $(".chips").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    node = b.dataset.id;
    chips();
    $(`.chips [data-id="${CSS.escape(node)}"]`)?.focus();
    machine("k3s");
    askMachine("k3s");
  };
  setInterval(() => {
    if (!document.hidden && status && open() && Date.now() - at >= EVERY[range]) ask();
  }, 1000);
  let width = 0;
  new ResizeObserver(([e]) => {
    if (Math.abs(e.contentRect.width - width) < 1) return;
    width = e.contentRect.width;
    draw();
  }).observe($("#dashboard .wrap"));
}
