// Tests for app/static/request.js: cleaning a name, checking the form, writing the request for Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyName, check, request } from '../app/static/request.js';

const values = { name: 'log-detective', job: 'Reads logs and explains what went wrong', edits: false, model: 'sonnet', color: 'cyan', hat: 'chef' };

/* ---------- tidyName ---------- */

test('tidyName turns a title into a file-friendly name', () => {
  assert.equal(tidyName('Log Detective!'), 'log-detective');
  assert.equal(tidyName('  my_new   agent '), 'my-new-agent');
});

test('tidyName turns runs of dashes into one', () => {
  assert.equal(tidyName('a--b'), 'a-b');
  assert.equal(tidyName('a - b'), 'a-b');
  assert.equal(tidyName('Log  --  Detective'), 'log-detective');
});

test('tidyName keeps at most 40 characters and no dash at the start or end', () => {
  const long = tidyName('a'.repeat(39) + ' bbbbbb');
  assert.equal(long.length <= 40, true);
  assert.equal(long.startsWith('-') || long.endsWith('-'), false);
  assert.equal(tidyName('---hello---'), 'hello');
  assert.equal(tidyName('a'.repeat(39) + '-b'), 'a'.repeat(39));   // the cut would leave a dash at the end
});

test('tidyName gives an empty text when nothing usable is left', () => {
  assert.equal(tidyName('!!!'), '');
  assert.equal(tidyName(''), '');
});

/* ---------- check ---------- */

test('check is happy with a good name and job', () => {
  assert.deepEqual(check({ name: 'log-detective', job: 'Reads logs' }, []), {});
});

test('check asks for a name', () => {
  assert.equal(typeof check({ name: '', job: 'x' }, []).name, 'string');
  assert.equal(typeof check({ name: '???', job: 'x' }, []).name, 'string');
});

test('check refuses a name that is taken, also when written differently', () => {
  const found = check({ name: 'Log Detective', job: 'x' }, ['log-detective']);
  assert.match(found.name, /log-detective/);
  assert.equal(check({ name: 'log-detective', job: 'x' }, new Set(['log-detective'])).name !== undefined, true);
});

test('check also knows a taken name that is written in the list the way the team file has it', () => {
  // The team has the names exactly as the agent files do, for example with capitals or spaces.
  assert.match(check({ name: 'log-detective', job: 'x' }, ['Log Detective']).name, /log-detective/);
  assert.match(check({ name: 'Log Detective', job: 'x' }, new Set(['LOG_DETECTIVE'])).name, /log-detective/);
});

test('check asks for a job, also when it is only spaces or line breaks', () => {
  assert.equal(typeof check({ name: 'ok', job: '' }, []).job, 'string');
  assert.equal(typeof check({ name: 'ok', job: ' \n  ' }, []).job, 'string');
});

test('check refuses the names of the built-in agents', () => {
  for (const name of ['claude', 'web-fetch', 'general-purpose']) {
    assert.equal(typeof check({ name, job: 'x' }, []).name, 'string', name);
  }
});

test('check reports both wrong fields at once', () => {
  const found = check({ name: '', job: '' }, []);
  assert.deepEqual(Object.keys(found).sort(), ['job', 'name']);
});

/* ---------- request ---------- */

test('request has the path of the file and all six values', () => {
  const text = request({ ...values, edits: true, model: 'opus' });
  assert.match(text, /~\/\.claude\/agents\/log-detective\.md/);
  assert.match(text, /name: log-detective/);
  assert.match(text, /job: Reads logs and explains what went wrong/);
  assert.match(text, /may: change files and run commands/);
  assert.match(text, /model: opus/);
  assert.match(text, /color: cyan/);
  assert.match(text, /hat: chef/);
});

test('request says "only look" for an agent that may not change things', () => {
  assert.match(request(values), /may: only look, never change anything/);
});

test('request puts line breaks in the job on one line', () => {
  const text = request({ ...values, job: 'Reads logs\nand explains\r\n\r\nwhat went wrong' });
  assert.match(text, /job: Reads logs and explains what went wrong\n/);
});

test('request cleans the name the same way as tidyName', () => {
  assert.match(request({ ...values, name: 'Log Detective!' }), /agents\/log-detective\.md/);
});

/* ---------- request: the whole text, for two different sets of values ---------- */

const CLOSING = 'Put color and hat in the top part of the file. The hat is for my agent office; Claude Code ignores it. Show me the file before you save it.';

test('request is exactly this text (an agent that may only look)', () => {
  assert.equal(request(values), `Create a new agent for me, for all my projects, in ~/.claude/agents/log-detective.md

name: log-detective
job: Reads logs and explains what went wrong
may: only look, never change anything
model: sonnet
color: cyan
hat: chef

${CLOSING}`);
});

test('request is exactly this text (an agent that may change things, with other values)', () => {
  const other = { name: ' Terraform  Helper!! ', job: 'Plans\nthe   next\r\nproject', edits: true, model: 'haiku', color: 'pink', hat: 'crown' };
  assert.equal(request(other), `Create a new agent for me, for all my projects, in ~/.claude/agents/terraform-helper.md

name: terraform-helper
job: Plans the next project
may: change files and run commands
model: haiku
color: pink
hat: crown

${CLOSING}`);
});
