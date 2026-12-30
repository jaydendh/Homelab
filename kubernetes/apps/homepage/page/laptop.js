// The screen of one agent's laptop: every command, file and search, as it happens. The lines come
// from the agents' hook, which hides passwords and keys before it sends them.
import { fill, get, html, moment } from "./dom.js";

const EVERY = 1500;
const DID = { Bash: "Runs", PowerShell: "Runs", Read: "Reads", Edit: "Edits", Write: "Writes", NotebookEdit: "Edits", Grep: "Searches for", Glob: "Looks for files", WebFetch: "Opens", WebSearch: "Searches the web for", Agent: "Asks", Skill: "Uses the skill" };
export const did = (tool) => DID[tool] ?? `Uses ${tool.startsWith("mcp__") ? tool.split("__").slice(2).join(" ").replaceAll("_", " ") || tool : tool}`;

export function took(ms) {
  if (ms < 950) return `${Math.max(0.1, ms / 1000).toFixed(1)} s`;
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  return ms < 3600000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 3600000).toFixed(1)} h`;
}

// How a line ended. Something still open is only called running while its agent is at work.
export function ending(line, now, busy) {
  if (line.state === "running") return busy ? ["run", `running, ${took(Math.max(0, now - line.start))}`] : ["", "no end seen"];
  const time = line.start != null && line.end != null ? took(Math.max(0, line.end - line.start)) : "";
  if (line.state === "failed") return ["bad", time ? `failed after ${time}` : "failed"];
  return line.state === "lost" ? ["", "no end seen"] : ["", time || "done"];
}

export class Laptop {
  constructor(box) {
    this.box = box;
    this.key = null;
    this.lines = null;
    this.now = 0;
    this.who = null;
    this.list = box.querySelector(".tty");
    box.addEventListener("close", () => { this.key = null; });
    box.addEventListener("click", (e) => { if (e.target === box) box.close(); }); // beside the laptop
    box.querySelector(".shut").onclick = () => box.close();
    setInterval(() => { if (this.key && !document.hidden) this.ask(); }, EVERY);
  }

  open(key) {
    Object.assign(this, { key, lines: null, who: null });
    this.list.filled = null;
    this.list.replaceChildren();
    if (!this.box.open) this.box.showModal();
    this.ask();
  }

  async ask() {
    const { key } = this, answer = await get(`/api/screen?${new URLSearchParams({ key })}`);
    if (key !== this.key) return;
    if (answer) Object.assign(this, { lines: answer.lines, now: answer.now });
    this.show();
  }

  about(who) {
    this.who = who;
    this.show();
  }

  show() {
    const { who, lines, list, box } = this;
    if (!who) return;
    box.querySelector("h2").textContent = `${who.name}'s laptop`;
    box.querySelector(".at").textContent = who.state;
    box.querySelector(".job").textContent = who.agent.task ? `Task: ${who.agent.task}` : who.agent.doing || "";
    const low = list.scrollHeight - list.scrollTop - list.clientHeight < 40, busy = who.online && ["working", "waiting"].includes(who.agent.state);
    if (lines?.length) fill(list, html`${lines.map((l) => {
      const [kind, end] = ending(l, this.now, busy), shell = l.tool === "Bash" || l.tool === "PowerShell";
      return html`<li class="${kind}"><p><time>${new Date(l.start ?? l.end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time>${l.note || did(l.tool)}<span>${end}</span></p>${l.line && html`<pre>${shell ? html`<i>$ </i>` : ""}${l.line}</pre>`}</li>`;
    })}`);
    else if (!lines) fill(list, html`<li>Turning it on</li>`);
    else fill(list, who.agent.steps.length
      ? html`<li>No commands from this agent yet. These are the steps the office knows.</li>${[...who.agent.steps].reverse().map((s) => html`<li><p><time>${moment(s.at)}</time>${s.text}</p></li>`)}`
      : html`<li>${who.online ? "Nothing yet. A command shows up here as soon as this agent runs one." : "The agent office is offline, so nothing reaches this laptop."}</li>`);
    if (low) list.scrollTop = list.scrollHeight;
  }
}
