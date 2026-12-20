// The "Add an agent" form, without the page: cleaning the name, checking the fields and writing the
// request that you give to Claude. No document and no window, so Node can test all of it.
// The form sends nothing anywhere. It only builds this text.

const MAX_NAME = 40;

// Names that Claude Code already uses for its own agents.
const RESERVED = ['claude', 'web-fetch', 'general-purpose'];

// "Log Detective!" becomes "log-detective": small letters, numbers and single dashes, 40 at most.
export function tidyName(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, MAX_NAME)
    .replace(/^-+|-+$/g, '');            // after the cut, so the cut can't leave a dash at the end
}

// Line breaks and runs of spaces become single spaces: the job stays on one line.
const oneLine = (text) => String(text).trim().replace(/\s+/g, ' ');

// Looks at the two text fields. `taken` is the list of names that already exist (any iterable).
// Returns a message for each wrong field and nothing for a right one: {} means all is well.
export function check({ name, job }, taken) {
  const found = {};
  const clean = tidyName(name);
  if (!clean) found.name = 'Give them a name first.';
  else if (RESERVED.includes(clean)) found.name = `${clean} is a name Claude Code already uses. Pick another.`;
  // The team has names as the agent files spell them (capitals, spaces), so clean them the same way.
  else if ([...taken].map((n) => tidyName(n)).includes(clean)) found.name = `There is already an agent called ${clean}.`;
  if (!oneLine(job)) found.job = 'Say in one sentence what they do.';
  return found;
}

// The text to give to Claude, which then creates the file.
export function request({ name, job, edits, model, color, hat }) {
  const clean = tidyName(name);
  return `Create a new agent for me, for all my projects, in ~/.claude/agents/${clean}.md

name: ${clean}
job: ${oneLine(job)}
may: ${edits ? 'change files and run commands' : 'only look, never change anything'}
model: ${model}
color: ${color}
hat: ${hat}

Put color and hat in the top part of the file. The hat is for my agent office; Claude Code ignores it. Show me the file before you save it.`;
}
