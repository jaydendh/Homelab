// Tests for atWork() and jobOf() in app/static/staff.js: who counts as at work, and what the card shows as their job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { atWork, jobOf } from '../app/static/staff.js';
import { STATE_TEXT } from '../app/static/scene.js';

test('atWork: every state the page knows, and the server\'s, says who is at work', () => {
  const working = ['typing', 'reading', 'working', 'thinking', 'waiting'];
  for (const state of working) assert.equal(atWork(state), true, state);
  for (const state of ['idle', 'resting', 'off']) assert.equal(atWork(state), false, state);
  for (const state of Object.keys(STATE_TEXT)) assert.equal(typeof atWork(state), 'boolean', state);
  assert.equal(atWork('resting'), false, 'a session after Stop is not at work');
});

test('jobOf: the card shows the own task while working, the last one (with titles for something over) otherwise', () => {
  const task = { task: 'now', steps: [{ text: 's' }] };
  assert.deepEqual(jobOf({ state: 'typing', ...task }), { job: { state: 'typing', ...task }, over: false });
  const resting = { state: 'resting', ...task };
  assert.deepEqual(jobOf(resting), { job: resting, over: true }, 'a resting session still shows its task and steps');
  assert.deepEqual(jobOf({ state: 'idle', before: task }), { job: task, over: true });
  assert.deepEqual(jobOf({ state: 'idle', before: null }), { job: null, over: true });
  assert.deepEqual(jobOf({ state: 'off', ...task }).over, true);
});
