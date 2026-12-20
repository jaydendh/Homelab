// Tests for app/static/looks.js: the names of the looks and what somebody looks like without a saved look.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLORS, HATS, CUTS, HAIR, SKIN, colorOf, labelOf, look, sameLook } from '../app/static/looks.js';
import { look as lookFromScene } from '../app/static/scene.js';
import { Person } from '../app/static/people.js';

const flat = { t: 3, dt: 0.016 };

// What the server accepts, read from its own source so that the two can't drift apart.
const source = readFileSync(new URL('../app/looks.py', import.meta.url), 'utf8');
const literal = (name) => [...source.match(new RegExp(`${name} = Literal\\[([^\\]]*)\\]`))[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);

test('looks: the lists are the ones of app/looks.py, in the same order', () => {
  assert.deepEqual(Object.keys(COLORS), literal('LookColor'));
  assert.deepEqual(Object.keys(HATS), literal('LookHat'));
  assert.deepEqual(Object.keys(CUTS), literal('LookCut'));
  assert.deepEqual(Object.keys(HAIR), literal('LookHair'));
  assert.deepEqual(Object.keys(SKIN), literal('LookSkin'));
});

test('looks: every color of hair and skin is a hex color, and every choice has a readable label', () => {
  for (const list of [COLORS, HAIR, SKIN]) for (const [name, hex] of Object.entries(list)) assert.match(hex, /^#[0-9a-f]{6}$/i, name);
  for (const name of Object.keys(HATS)) assert.match(labelOf(name, HATS), /^[A-Z][a-z]+( [a-z]+)?$/);
  assert.equal(labelOf('graduation', HATS), 'Graduation hat');
  assert.equal(labelOf('chestnut', HAIR), 'Chestnut');
  assert.equal(labelOf('bun', CUTS), 'Bun');
  assert.equal(colorOf('__proto__'), COLORS.clay);
});

// look() as it was in 0.1.0: the hair number 0 to 5 was the color, the cut (number % 3) and the side of the fringe (number % 2).
const OLD_COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
const OLD_HATS = ['cap', 'helmet', 'glasses', 'graduation', 'beanie', 'headphones', 'crown', 'chef', 'bow'];
const OLD_DEFAULT = { scout: { color: 'blue', hat: 'cap' }, builder: { color: 'orange', hat: 'helmet' }, reviewer: { color: 'purple', hat: 'glasses' }, tutor: { color: 'green', hat: 'graduation' } };
const oldHash = (text) => [...String(text)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
function oldLook(who, agent = null) {
  const isSession = who.parent === null, name = who.role ?? who.name, seed = isSession ? who.id : name;
  const own = agent ?? (who.name !== undefined ? who : null);
  const known = isSession ? { color: 'clay', hat: 'none' } : Object.hasOwn(OLD_DEFAULT, name) ? OLD_DEFAULT[name] : null;
  return { color: own?.color || known?.color || OLD_COLORS[oldHash(name) % OLD_COLORS.length], hat: own?.hat || known?.hat || OLD_HATS[oldHash(name + 'hat') % OLD_HATS.length], hair: oldHash('hair' + seed) % 6, skin: oldHash('skin' + seed) % 4 };
}
const oldSeed = (s) => (s.hair * 7 + s.skin * 13 + (s.color?.length ?? 0) * 5 + (s.hat?.length ?? 0) * 3) % 17;

function sameAsOld(who, agent, label) {
  const old = oldLook(who, agent), now = look(who, agent);
  assert.deepEqual(Object.keys(now), ['color', 'hat', 'cut', 'hair', 'skin'], label);
  assert.equal(now.color, old.color, label);
  assert.equal(now.hat, old.hat, label);
  assert.equal(now.cut, ['long', 'bun', 'short'][old.hair % 3], `${label}: cut`);
  assert.equal(now.hair, ['brown', 'black', 'chestnut', 'blond', 'purple', 'red'][old.hair], `${label}: hair color`);
  assert.equal(Object.keys(HAIR).indexOf(now.hair) % 2, old.hair % 2, `${label}: side of the fringe`);
  assert.equal(now.skin, ['light', 'tan', 'brown', 'dark'][old.skin], `${label}: skin`);
  assert.equal(new Person(now).seed, oldSeed(old), `${label}: the rhythm of the movements`);
}

test('looks: without a saved look everybody is the same as in 0.1.0 (200 names, 50 sessions)', () => {
  for (let i = 0; i < 200; i++) sameAsOld({ role: `helper-${i}-${i * 7919}`, id: 's:' + i, parent: 's' }, null, `name ${i}`);
  for (const role of ['scout', 'builder', 'reviewer', 'tutor']) sameAsOld({ role, id: 's:x', parent: 's' }, null, role);
  for (let i = 0; i < 50; i++) sameAsOld({ role: 'claude', id: `session-${i}-${i * 104729}`, parent: null }, null, `session ${i}`);
  sameAsOld({ role: 'scout', id: 's:a', parent: 's' }, { name: 'scout', color: 'red', hat: 'none' }, 'own color and hat');
  sameAsOld({ name: 'mine', color: 'cyan', hat: 'chef' }, null, 'a team entry');
  assert.equal(lookFromScene, look, 'scene.js still exports it');
});

test('looks: a saved look wins as a whole, a word we do not know falls back for that key only', () => {
  const who = { role: 'scout', id: 's:a', parent: 's' }, saved = { color: 'pink', hat: 'crown', cut: 'short', hair: 'red', skin: 'dark' };
  assert.deepEqual(look(who, null, saved), saved);
  assert.deepEqual(look(who, { name: 'scout', color: 'green', hat: 'bow' }, saved), saved, 'the agent file does not matter');
  const plain = look(who);
  assert.deepEqual(look(who, null, { ...saved, hat: 'wizard', hair: 7, skin: null }), { ...saved, hat: plain.hat, hair: plain.hair, skin: plain.skin });
  for (const strange of [null, undefined, 'red', 5, [], {}, { color: '__proto__', hat: 'constructor', cut: 'toString', hair: {}, skin: [] }]) assert.deepEqual(look(who, null, strange), plain, JSON.stringify(strange));
  assert.equal(look({ role: 'claude', id: 'abc', parent: null }, null, { ...saved, color: 'clay' }).color, 'clay');
});

test('looks: sameLook compares the five words', () => {
  const a = look({ role: 'scout', id: 's:a', parent: 's' });
  assert.equal(sameLook(a, { ...a }), true);
  assert.equal(sameLook(a, { ...a, cut: a.cut === 'long' ? 'short' : 'long' }), false);
});

test('looks: every cut with every hair color and every hat builds a person', () => {
  for (const cut of Object.keys(CUTS)) for (const hair of Object.keys(HAIR)) for (const hat of Object.keys(HATS)) {
    const person = new Person({ color: 'blue', hat, cut, hair, skin: 'tan' });
    person.pose('stand', flat);
    person.pose('typing', { ...flat, seated: true, low: 0.2 });
  }
  const parts = (cut, hat) => new Person({ color: 'blue', hat, cut, hair: 'brown', skin: 'tan' }).head.children.length;
  assert.ok(parts('long', 'none') > parts('short', 'none'), 'long hair has locks at the sides');
  assert.ok(parts('bun', 'none') > parts('short', 'none'), 'a bun is something');
  assert.equal(parts('bun', 'cap'), parts('short', 'cap'), 'a hat covers the bun');
});

test('looks: strange names and unknown words are harmless', () => {
  for (const role of ['__proto__', 'constructor', 'toString', '../x', 'a'.repeat(41), '😀', '']) {
    for (const parent of ['s', null]) {
      const style = look({ role, id: role, parent });
      assert.ok(Object.hasOwn(COLORS, style.color) && Object.hasOwn(HATS, style.hat) && Object.hasOwn(CUTS, style.cut) && Object.hasOwn(HAIR, style.hair) && Object.hasOwn(SKIN, style.skin), role);
      new Person(style).pose('walk', flat);
    }
  }
  new Person({}).pose('stand', flat);
  new Person({ color: '__proto__', hat: '__proto__', cut: '__proto__', hair: '__proto__', skin: '__proto__' }).pose('stand', flat);
});
