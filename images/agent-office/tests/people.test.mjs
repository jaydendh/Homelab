// Tests for app/static/people.js: the people of the 3D office. three.js builds shapes in Node, only drawing doesn't work here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLORS, HATS, Person, colorOf } from '../app/static/people.js';
import { CUTS, HAIR, SKIN } from '../app/static/looks.js';
import { look } from '../app/static/scene.js';

// What the server accepts for a color and a hat, read from its own source so that the two can't drift apart.
const source = readFileSync(new URL('../app/office.py', import.meta.url), 'utf8');
const literal = (name) => [...source.match(new RegExp(`${name} = Literal\\[([^\\]]*)\\]`))[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
const POSES = ['walk', 'stand', 'use', 'hand', 'typing', 'reading', 'thinking', 'sit', 'nap', 'sip'];
const flat = { t: 3, dt: 0.016 };

test('people: COLORS and HATS have a value for everything the server accepts', () => {
  const colors = literal('Color'), hats = literal('Hat');
  assert.ok(colors.length >= 8 && hats.length >= 9, 'the lists were read');
  for (const color of colors.filter(Boolean)) assert.match(COLORS[color], /^#[0-9a-f]{6}$/i, `color ${color}`);
  for (const hat of hats.filter(Boolean)) assert.equal(typeof HATS[hat], 'string', `hat ${hat}`);
  assert.match(COLORS.clay, /^#[0-9a-f]{6}$/i);
  assert.ok(Object.keys(HATS).includes('none'));
});

test('people: every pose can be drawn for every hat, standing, seated and carrying something', () => {
  for (const hat of Object.keys(HATS)) {
    const person = new Person({ color: 'blue', hat, cut: 'bun', hair: 'black', skin: 'brown' });
    for (const pose of POSES) {
      person.pose(pose, flat);
      person.pose(pose, { ...flat, pace: 0.05, carry: 'folder' });
      person.pose(pose, { ...flat, seated: true, low: 0.2, still: true });
    }
    for (const carry of ['paper', 'folder', null]) person.pose('walk', { ...flat, carry });
  }
});

test('people: every hair and skin works, and the same style builds the same person', () => {
  for (const hair of Object.keys(HAIR)) for (const skin of Object.keys(SKIN)) for (const cut of Object.keys(CUTS)) new Person({ color: 'red', hat: 'cap', cut, hair, skin }).pose('stand', flat);
  const count = (hat) => new Person({ color: 'red', hat, cut: 'long', hair: 'brown', skin: 'light' }).head.children.length;
  assert.equal(count('cap'), count('cap'));
  assert.ok(count('crown') > count('none'), 'a crown is something');
});

test('people: an unknown color gives clay and an unknown hat gives nothing', () => {
  const jumper = (color) => new Person({ color, hat: 'none', cut: 'long', hair: 'brown', skin: 'light' }).body.children[0].material.color.getHexString();
  assert.equal(jumper('no-such-color'), jumper('clay'));
  assert.equal(jumper(undefined), jumper('clay'));
  assert.equal(jumper('__proto__'), jumper('clay'));
  assert.notEqual(jumper('blue'), jumper('clay'));
  assert.equal(colorOf('toString'), COLORS.clay);
  assert.equal(colorOf('blue'), COLORS.blue);
  const parts = (hat) => new Person({ color: 'red', hat, cut: 'long', hair: 'brown', skin: 'light' }).head.children.length;
  assert.equal(parts('no-such-hat'), parts('none'));
  assert.equal(parts('__proto__'), parts('none'));
  assert.equal(parts(undefined), parts('none'));
  new Person({ color: 'no-such-color', hat: 'no-such-hat', cut: 'no-such-cut', hair: 'no-such-hair', skin: 99 }).pose('walk', flat);   // a word we don't know for hair or skin still works
});

test('people: what scene.js calls a look can always be built', () => {
  for (const role of ['scout', 'builder', 'reviewer', 'tutor', 'log-detective', '__proto__', 'x']) {
    const style = look({ parent: 'x', role });
    new Person(style).pose('typing', flat);
    assert.ok(COLORS[style.color], `${role}: ${style.color}`);
    assert.equal(typeof HATS[style.hat], 'string', `${role}: ${style.hat}`);
  }
});

test('people: persons share their shapes and paint, so a person who leaves leaves nothing to free', () => {
  const a = new Person({ color: 'green', hat: 'chef', cut: 'long', hair: 'brown', skin: 'light' }), b = new Person({ color: 'green', hat: 'chef', cut: 'long', hair: 'brown', skin: 'light' });
  assert.equal(a.body.children[0].geometry, b.body.children[0].geometry);
  assert.equal(a.body.children[0].material, b.body.children[0].material);
});
