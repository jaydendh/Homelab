// Reads the tasks of one roadmap file (Markdown). A port of the counting rules in
// kubernetes/apps/roadmap-progress/progress.py (heading_text and count_sections), so that
// both programs see the same tasks. Standard library only.

export const SKIPPED = new Set(["readme.md", "roadmap.md", "log.md", "focus.md", "inbox.md"]);
export const NO_HEADING = "Without a heading";

const HEADING_MAX = 80;
const HEADING_RAW_MAX = 2000; // a longer raw heading is cut first, so hostile lines stay fast
const TITLE_MAX = 300;

// The characters Python's str.strip() and str.split() treat as white space.
const WS = "\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP_START = new RegExp("^[" + WS + "]+");
const STRIP_END = new RegExp("[" + WS + "]+$");
const WS_RUN = new RegExp("[" + WS + "]+");

const TASK = /^[ \t]*(?:[-*+]|\p{Nd}+[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/u;
// A code block may start after list markers ("- ```bash"). Groups of FENCE: the markers and
// indent before the fence, the fence, the rest of the line.
const MARKERS_SOURCE = "(?:[ \\t]*(?:[-*+]|\\p{Nd}+[.)])(?=[ \\t]))*[ \\t]*";
const MARKERS = new RegExp("^" + MARKERS_SOURCE, "u");
const FENCE = new RegExp("^(" + MARKERS_SOURCE + ")(`{3,}|~{3,})(.*)$", "su");
const HEADING = /^ {0,3}#{1,6}(?: |$)/;
const CLOSING_HASHES = /(?:^|[ \t]+)#+[ \t]*$/;
// A link or image: text that may hold one level of [brackets], then an address that may hold
// (parentheses) or be written <like this>. Nested links need more than one pass.
const LINK = /!?\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\((?:\s*<[^<>]*>[^()]*|(?:[^()]|\([^()]*\))*)\)/g;
const LINE_END = /\r\n|\r|\n/;

const strip = (s) => s.replace(STRIP_START, "").replace(STRIP_END, "");
const lstrip = (s) => s.replace(STRIP_START, "");

// Python counts characters as code points; so does this.
function cutChars(text, max) {
  if (text.length <= max) return text; // fewer UTF-16 units means fewer characters
  return Array.from(text).slice(0, max).join("");
}
function countChars(text) {
  return text.length <= HEADING_MAX ? text.length : Array.from(text).length;
}

// Python's str.expandtabs(4), for one line.
function expandTabs(line) {
  if (!line.includes("\t")) return line;
  let out = "";
  let column = 0;
  for (const ch of line) {
    if (ch === "\t") {
      const n = 4 - (column % 4);
      out += " ".repeat(n);
      column += n;
    } else {
      out += ch;
      column += 1;
    }
  }
  return out;
}

// Markdown text as plain text: no link addresses, no * ` or ~~, white space joined, cut at `max`
// characters with an ellipsis. Returns "" if nothing is left.
function plainText(raw, max) {
  let text = strip(raw);
  const cut = Array.from(text).length > HEADING_RAW_MAX;
  text = cutChars(text, HEADING_RAW_MAX).replace(CLOSING_HASHES, "");
  for (;;) { // the address of a link is not shown; nested links go one level per pass
    const plain = text.replace(LINK, "$1");
    if (plain === text) break;
    text = plain;
  }
  if (cut && text.includes("](")) { // the cut may have opened a link's address: drop it from there
    text = text.slice(0, text.lastIndexOf("]("));
  }
  for (const mark of ["*", "`", "~~"]) text = text.replaceAll(mark, "");
  text = text.split(WS_RUN).filter((w) => w !== "").join(" ");
  if (countChars(text) > max) text = text.slice(0, 0) + strip(cutChars(text, max)).replace(STRIP_END, "") + "…";
  return text;
}

/** The text after a heading's opening #s, as plain text, at most 80 characters. */
export function headingText(raw) {
  return plainText(raw, HEADING_MAX) || NO_HEADING;
}

// Walks the file once. Returns [{ task, section, index }] where `section` is a number that is the
// same for the tasks of one heading's section (two headings with the same text get two), and
// `index` is the task's line in `text.split(LINE_END)`.
function scan(text) {
  const found = [];
  let name = NO_HEADING;
  let section = -1; // the section that takes the next task; -1 until there is one
  let sections = 0;
  let fence = null; // [character, length, column] while inside a code block
  let item = 0; // the column where the text of the current list item starts
  let open = null; // the task that collects notes: { lines, indent, column }
  let place = 0;

  const note = (line, indent) => {
    if (open && indent > open.indent) {
      open.lines.push(line.slice(Math.min(indent, open.column)).replace(STRIP_END, ""));
    } else {
      open = null;
    }
  };

  for (const [index, original] of text.split(LINE_END).entries()) {
    const line = expandTabs(original);
    if (!strip(line)) continue;
    const indent = line.length - lstrip(line).length;
    const m = FENCE.exec(line);
    if (fence) {
      const [char, length, column] = fence;
      if (indent >= column) {
        note(line, indent);
        if (m && !strip(m[1]) && m[2][0] === char && m[2].length >= length && !strip(m[3])) {
          fence = null;
        }
        continue;
      }
      fence = null; // the list item ended, and its code block with it
    }
    const markers = MARKERS.exec(line)[0];
    item = strip(markers) ? markers.length : Math.min(item, indent);
    const heading = HEADING.exec(line);
    if (heading) {
      name = headingText(line.slice(heading[0].length));
      section = -1;
      open = null;
      continue;
    }
    if (TASK.test(line)) {
      if (section === -1) section = sections++;
      const box = original.indexOf("[");
      const task = {
        heading: name,
        raw: strip(original.slice(box + 3)),
        title: "",
        done: "xX".includes(line[line.indexOf("[") + 1]),
        place: place++,
        notes: "",
      };
      task.title = plainText(task.raw, TITLE_MAX);
      found.push({ task, section, index, lines: [] });
      open = { lines: [], indent, column: item };
      found[found.length - 1].lines = open.lines;
    } else {
      note(line, indent);
    }
    if (m && !(m[2][0] === "`" && m[3].includes("`"))) {
      fence = [m[2][0], m[2].length, item];
    }
  }
  for (const f of found) f.task.notes = f.lines.join("\n");
  return found;
}

/** The tasks of a file in file order. See the plan for the fields. */
export function parseTasks(text) {
  return scan(text).map((f) => f.task);
}

/** [{ task, index }] in file order: each task and its line in `text.split(/\r\n|\r|\n/)`. For the writer. */
export function taskLines(text) {
  return scan(text).map((f) => ({ task: f.task, index: f.index }));
}

/** [[heading, done, total]] in file order, for headings with tasks outside code blocks. */
export function countSections(text) {
  const result = [];
  let last = -1;
  for (const { task, section } of scan(text)) {
    if (section !== last) {
      result.push([task.heading, 0, 0]);
      last = section;
    }
    const entry = result[result.length - 1];
    entry[2] += 1;
    if (task.done) entry[1] += 1;
  }
  return result;
}
