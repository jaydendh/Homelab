// Tests for app/static/stagebits.js: who owns the wheel and a swipe, and how far the loading is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelIsOurs, dragIsOurs, loadShare } from '../app/static/stagebits.js';

test('wheel: in a frame it is the page around until somebody steps in', () => {
  assert.equal(wheelIsOurs({ framed: true, inside: false }), false);
  assert.equal(wheelIsOurs({ framed: true, inside: false, ctrl: true }), false);
  assert.equal(wheelIsOurs({ framed: true, inside: true }), true);
  assert.equal(wheelIsOurs({ framed: true, inside: true, pageScrolls: true }), true);
});

test('wheel: on its own the office zooms, unless the page can scroll (and a pinch always zooms)', () => {
  assert.equal(wheelIsOurs({ framed: false, inside: false }), true);
  assert.equal(wheelIsOurs({ framed: false, inside: false, pageScrolls: true }), false);
  assert.equal(wheelIsOurs({ framed: false, inside: false, pageScrolls: true, ctrl: true }), true);
});

test('drag: in a frame a finger scrolls the page around until somebody steps in; a mouse drag may turn the office', () => {
  assert.equal(dragIsOurs({ framed: true, inside: false, pointerType: 'touch' }), false);
  assert.equal(dragIsOurs({ framed: true, inside: false, pointerType: 'pen' }), false);
  assert.equal(dragIsOurs({ framed: true, inside: false, pointerType: 'mouse' }), true);
  assert.equal(dragIsOurs({ framed: true, inside: true, pointerType: 'touch' }), true);
  assert.equal(dragIsOurs({ framed: false, inside: false, pointerType: 'touch' }), true);
});

test('loading: the bar starts empty, stays between 0 and 1 and ends full', () => {
  assert.equal(loadShare({ sizes: [], files: 10, done: 0 }), 0);
  assert.equal(loadShare({ sizes: [0], files: 10, done: 500 }), 0, 'sizes unknown: nothing to say yet');
  assert.equal(loadShare({ sizes: [100], files: 2, done: 50 }), 0.25);
  assert.equal(loadShare({ sizes: [100, 300], files: 2, done: 400 }), 1);
  assert.equal(loadShare({ sizes: [100, 0], files: 2, done: 100 }), 0.5, 'a file of unknown size counts as the average');
  assert.equal(loadShare({ sizes: [100], files: 1, done: 999 }), 1, 'more came in than said: full, not more');
  let last = 0;
  for (const [sizes, done] of [[[100], 10], [[100, 100], 30], [[100, 100, 400], 80], [[100, 100, 400], 600]]) {
    const share = loadShare({ sizes, files: 3, done });
    assert.ok(share >= 0 && share <= 1);
    last = share;
  }
  assert.equal(last, 1);
});
