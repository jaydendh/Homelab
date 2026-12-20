// The finished rooms (app/static/look/): made by art/rooms.py, read by the page (world.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const LOOK = fileURLToPath(new URL('../app/static/look/', import.meta.url));
const NAMES = ['office0', 'office1', 'office2', 'office3', 'files', 'meeting1', 'meeting2', 'coffee', 'you', 'servers1', 'servers2', 'vacant', 'lounge0', 'lounge1', 'lounge2', 'corridor', 'lift', 'stairs'];
const CODES = [0, 40, 80, 120, 160, 200];
const rooms = JSON.parse(readFileSync(join(LOOK, 'rooms.json'), 'utf8'));
// A picture is a RIFF file: "RIFF", its length, "WEBP", then chunks. Only the chunks a picture needs may be there (no EXIF, XMP or ICCP).
const CHUNKS = ['VP8 ', 'VP8L', 'VP8X', 'ALPH'];
function pictureProblem(buf) {
  if (buf.length < 12 || buf.subarray(0, 4).toString('latin1') !== 'RIFF' || buf.subarray(8, 12).toString('latin1') !== 'WEBP') return 'not a WebP file';
  if (buf.readUInt32LE(4) + 8 !== buf.length) return 'the length in the header does not fit the file';
  for (let at = 12; at < buf.length;) {
    if (at + 8 > buf.length) return 'a chunk is cut off';
    const id = buf.subarray(at, at + 4).toString('latin1'), size = buf.readUInt32LE(at + 4);
    if (!CHUNKS.includes(id)) return `chunk ${id} is not allowed`;
    at += 8 + size + (size % 2);
    if (at > buf.length + 1) return 'a chunk is cut off';
  }
  return null;
}

// rooms.json may hold only known fields with numbers in them, so no name and no path can be in it.
const FIELDS = ['width', 'index', 'halos', 'screen', 'windows', 'glass', 'flames', 'lift'];
const packed = (text) => typeof text === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(text) && text.length % 4 === 0 && Buffer.from(text, 'base64').toString('base64') === text;
function strangeIn(records) {
  return records.flatMap(({ name, corners, faces, ...rest }) => [
    ...(NAMES.includes(name) ? [] : ['name']),
    ...([corners, faces].every(packed) ? [] : ['packed numbers']),
    ...Object.keys(rest).filter((key) => !FIELDS.includes(key) || ![rest[key]].flat(2).every(Number.isFinite)),
  ]);
}
const bytes = (text) => Uint8Array.from(Buffer.from(text, 'base64'));
const isOffice = (room) => room.name.startsWith('office');

test('all 18 rooms are there, once', () => {
  assert.deepEqual(rooms.map((r) => r.name).sort(), [...NAMES].sort());
});

test('every room has the fields the page reads', () => {
  for (const r of rooms) {
    assert.ok(r.width > 0, r.name);
    assert.ok(r.index === 2 || r.index === 4, r.name);
    // The lists are optional (a corridor has no lamps): when there, every entry has its size.
    for (const [key, size] of [['halos', 5], ['windows', 5], ['flames', 3]]) {
      for (const entry of r[key] ?? []) assert.equal(entry.length, size, `${r.name} ${key}`);
    }
    assert.equal(r.lift?.length, r.name === 'lift' ? 5 : undefined, r.name);
    if (r.name === 'coffee') assert.ok(r.flames.length > 0);
  }
});

test('corners and faces decode, and agree with each other', () => {
  for (const r of rooms) {
    const raw = bytes(r.corners), faces = bytes(r.faces);
    assert.ok(raw.length > 0 && raw.length % 16 === 0, `${r.name} corners`);
    assert.ok(faces.length > 0 && faces.length % (3 * r.index) === 0, `${r.name} faces`);
    const data = new DataView(raw.buffer), n = raw.length / 16;
    const entries = new DataView(faces.buffer);
    for (let i = 0; i < faces.length; i += r.index) {
      const at = r.index === 2 ? entries.getUint16(i, true) : entries.getUint32(i, true);
      assert.ok(at < n, `${r.name}: a face points to corner ${at} of ${n}`);
    }
    for (let i = 0, o = 0; i < n; i++, o += 16) {
      const x = data.getInt16(o, true) / 1000, y = data.getInt16(o + 2, true) / 1000, z = data.getInt16(o + 4, true) / 1000;
      assert.ok(x >= -0.2 && x <= r.width + 0.2, `${r.name} corner ${i}: x ${x}`);
      assert.ok(y >= -2.2 && y <= 3.2, `${r.name} corner ${i}: y ${y}`);
      assert.ok(z >= -0.5 && z <= 3.3, `${r.name} corner ${i}: z ${z}`);
      assert.ok(CODES.includes(data.getUint8(o + 15)), `${r.name} corner ${i}: code ${data.getUint8(o + 15)}`);
    }
  }
});

test('only offices have a screen, glass and an -off picture', () => {
  const files = new Set(readdirSync(LOOK));
  for (const r of rooms) {
    if (isOffice(r)) {
      assert.equal(r.screen?.length, 6, r.name);
      assert.equal(r.glass?.length, 5, r.name);
      assert.ok(files.has(`${r.name}-off.webp`), r.name);
    } else {
      assert.equal(r.screen, undefined, r.name);
      assert.equal(r.glass, undefined, r.name);
      assert.ok(!files.has(`${r.name}-off.webp`), r.name);
    }
  }
});

test('the pictures are the rooms pictures, nothing missing and nothing extra', () => {
  const wanted = rooms.flatMap((r) => (isOffice(r) ? [`${r.name}.webp`, `${r.name}-off.webp`] : [`${r.name}.webp`]));
  const found = readdirSync(LOOK).filter((f) => f !== 'rooms.json');
  assert.deepEqual(found.sort(), wanted.sort());
  for (const f of found) assert.equal(pictureProblem(readFileSync(join(LOOK, f))), null, f);
});

test('the folder is at most 7 MB', () => {
  const total = readdirSync(LOOK).reduce((sum, f) => sum + statSync(join(LOOK, f)).size, 0);
  assert.ok(total <= 7 * 1024 * 1024, `${total} bytes`);
});

test('nothing private is in rooms.json or in the pictures', () => {
  assert.deepEqual(strangeIn(rooms), []);
  // The pictures are compressed data, so words can't be searched there: any metadata chunk is refused by pictureProblem.
});

test('the checks notice damage (made in memory)', () => {
  const picture = readFileSync(join(LOOK, 'vacant.webp'));
  assert.equal(pictureProblem(picture), null);
  assert.ok(pictureProblem(picture.subarray(0, picture.length >> 1)));
  const exif = Buffer.concat([picture, Buffer.from('EXIF\x04\0\0\0abcd', 'latin1')]);
  exif.writeUInt32LE(exif.length - 8, 4);
  assert.match(pictureProblem(exif), /EXIF/);
  assert.ok(pictureProblem(Buffer.from(picture.toString('latin1').replace(/\n/g, '\r\n'), 'latin1')));
  const [first] = rooms;
  assert.deepEqual(strangeIn([{ ...first, path: 'C:\\Users\\x' }]), ['path']);
  assert.deepEqual(strangeIn([{ ...first, glass: [1, 2, 3, 4, 'me'] }]), ['glass']);
  assert.deepEqual(strangeIn([{ ...first, glass: null }]), ['glass']);
  assert.deepEqual(strangeIn([{ ...first, name: 'me' }]), ['name']);
  for (const bad of [first.corners.slice(0, -1), first.corners + '=', first.corners + '\\', first.corners + ' me', null, 5]) {
    assert.deepEqual(strangeIn([{ ...first, corners: bad }]), ['packed numbers']);
  }
});

test('git leaves the pictures alone (binary) and keeps rooms.json at LF', () => {
  const attr = (name, key) => execFileSync('git', ['-C', LOOK, 'check-attr', key, '--', name], { encoding: 'utf8' }).trim();
  assert.match(attr('office0.webp', 'text'), /text: unset$/);
  assert.match(attr('rooms.json', 'eol'), /eol: lf$/);
  assert.ok(!readFileSync(join(LOOK, 'rooms.json'), 'utf8').includes('\r'));
});
