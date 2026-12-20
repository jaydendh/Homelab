// The 3D building of the agent office. scene.js says who is where and what they do; this file shows it.
// The rooms were made in Blender, with their soft light already worked out (look/rooms.json and the
// pictures next to it). People are built and moved by people.js.
//
// Texts only ever go in with textContent or fillText, never as HTML.

import * as THREE from './vendor/three.js';
import { Person, COLORS, peopleLights, colorOf } from './people.js';
import { wheelIsOurs, dragIsOurs, loadShare } from './stagebits.js';
import { U, HALL, DEEP, STRIP, DROP, columns, rowsOf, terrace, terraces, corner, place, heading, sits, loungeStyles } from './space.js';

const W = 3.6, TOP = 6, TILT = 0.6;
const hash = (text) => [...String(text)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

/* ---------- loading ---------- */

// Fetches a file. `tally` hears of the size of the file when it starts and of every piece that comes in.
// Says what is wrong in words: the file's name and what happened.
async function bytes(url, tally) {
  const name = new URL(url).pathname.split('/').slice(-2).join('/');
  let answer;
  try { answer = await fetch(url); } catch { throw new Error(`${name} could not be fetched (is the server there?)`); }
  if (!answer.ok) throw new Error(`${name} answered ${answer.status}`);
  const said = Number(answer.headers.get('content-length')) || 0, index = tally.start(said), parts = [];
  let got = 0;
  try {
    const reader = answer.body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; tally.add(value.length); }
  } catch { throw new Error(`${name} was cut off after ${got} bytes`); }
  if (said && got !== said) throw new Error(`${name} was cut off: ${got} of ${said} bytes`);
  tally.sizes[index] = got;
  return new Blob(parts);
}

const unpack = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
const LOOK = new URL('./look/', import.meta.url).href;     // the rooms: found from this file, because the page is at / and its files at /static/

// The packed corners of a room (16 bytes each, written by rooms.py) as a shape for three.js.
function geometryOf(record) {
  const data = new DataView(unpack(record.corners)), n = data.byteLength / 16, faces = unpack(record.faces);
  const position = new Float32Array(n * 3), spot = new Uint16Array(n * 2), tint = new Uint8Array(n * 4);
  for (let i = 0, o = 0; i < n; i++, o += 16) {
    position[i * 3] = data.getInt16(o, true) / 1000;
    position[i * 3 + 1] = data.getInt16(o + 4, true) / 1000;
    position[i * 3 + 2] = DEEP - data.getInt16(o + 2, true) / 1000;
    spot[i * 2] = data.getUint16(o + 8, true); spot[i * 2 + 1] = data.getUint16(o + 10, true);
    for (let k = 0; k < 4; k++) tint[i * 4 + k] = data.getUint8(o + 12 + k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('spot', new THREE.BufferAttribute(spot, 2, true));
  g.setAttribute('tint', new THREE.BufferAttribute(tint, 4, true));
  g.setIndex(new THREE.BufferAttribute(record.index === 2 ? new Uint16Array(faces) : new Uint32Array(faces), 1));
  g.computeBoundingSphere();
  return g;
}

/* ---------- how a room is painted ---------- */

const ROOM_VERTEX = `
attribute vec2 spot; attribute vec4 tint;
varying vec2 vSpot; varying vec3 vPaint; flat varying float vCode; varying vec3 vAt;
void main() {
  vSpot = spot; vCode = floor(tint.a * 255.0 + 0.5); vAt = position;
  vPaint = pow(tint.rgb, vec3(2.2));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const ROOM_FRAGMENT = `
uniform sampler2D light, dark; uniform vec3 wall, rug; uniform float lit, time, hover;
varying vec2 vSpot; varying vec3 vPaint; flat varying float vCode; varying vec3 vAt;
vec3 fall(sampler2D map) { return pow(texture2D(map, vSpot).rgb, vec3(2.4)) * ${TOP.toFixed(1)}; }
void main() {
  vec3 l = mix(fall(dark) * 0.75, fall(light), lit);
  vec3 c = vPaint;
  if (vCode == 40.0) c = wall;
  if (vCode == 80.0) c = rug;
  vec3 seen = c * l * (1.0 + hover * 0.22);
  if (vCode == 120.0) seen = c * mix(0.06, 1.5, lit);
  if (vCode == 160.0) { vec3 q = floor(vAt * 40.0); float on = step(0.3, fract(sin(dot(q, vec3(12.9, 78.2, 37.7)) + floor(time * 2.5 + fract(q.x * 0.37) * 9.0) * 1.7) * 43758.5)); seen = c * (0.12 + on * 1.6); }
  if (vCode == 200.0) seen = c * (0.9 + hover * 0.5);
  gl_FragColor = vec4(seen, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const linear = (color) => new THREE.Color(color);
// The wall and the rug take the color of whoever the office belongs to, mixed with warm paint.
const wallFor = (color) => linear('#c9b08f').lerp(linear(color), 0.42).multiplyScalar(0.92);
const rugFor = (color) => linear('#8f5a45').lerp(linear(color), 0.72).multiplyScalar(0.8);
const WALLS = { files: '#8fa283', meeting: '#86a3a8', coffee: '#d1a077', you: '#b98a63', servers: '#8e93ad', vacant: '#b5a590', lounge: '#a9b08c' };

/* ---------- small moving pictures: screens, windows, fire ---------- */

function board(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return { g: c.getContext('2d'), map, w, h };
}

const SCREEN_BACK = { typing: '#2a2438', thinking: '#2a2438', reading: '#f4ead6', working: '#16281f', waiting: '#5a2018', away: '#2c2233' };

// What is on a screen while somebody types, reads, works, thinks, waits or is away. `f` counts up 8 times a second.
function drawScreen({ g, w, h }, state, f) {
  g.fillStyle = SCREEN_BACK[state]; g.fillRect(0, 0, w, h);
  const t = Math.floor(f / 2);
  if (state === 'typing' || state === 'thinking') { const C = ['#8fc1ff', '#ffc078', '#a8e29c', '#e0b4ff'], k = state === 'typing' ? t : 0; for (let r = 0; r < 7; r++) { const q = r + k; g.fillStyle = C[q % 4]; g.fillRect(10 + (q % 3) * 12, 9 + r * 11, 24 + ((q * 29) % 62), 5); } }
  if (state === 'reading') { g.fillStyle = '#b5563f'; g.fillRect(16, 10, 50, 6); g.fillStyle = '#a3927c'; for (let r = 0; r < 6; r++) g.fillRect(16, 24 + r * 10, 96 - ((r + Math.floor(t / 4)) % 3) * 20, 4); }
  if (state === 'working') { g.fillStyle = '#7ff0a8'; for (let r = 0; r < 6; r++) g.fillRect(10, 9 + r * 11, 18 + (((r + t) * 37) % 80), 5); if (t % 2) g.fillRect(10, 76, 10, 6); }
  if (state === 'waiting') { g.fillStyle = '#ffd9a0'; g.font = '700 46px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.fillText('?', w / 2, 60); }
  if (state === 'away') {                                           // a campfire in the hills
    g.fillStyle = '#4a3350'; g.beginPath(); g.moveTo(0, 62); g.lineTo(34, 34); g.lineTo(62, 58); g.lineTo(94, 28); g.lineTo(w, 60); g.lineTo(w, h); g.lineTo(0, h); g.fill();
    g.fillStyle = '#ffe9b8'; for (let k = 0; k < 9; k++) if ((k * 7 + Math.floor(f / 6)) % 9) g.fillRect((k * 41) % w, 6 + ((k * 17) % 24), 2, 2);
    g.fillStyle = '#ff9a4a'; g.beginPath(); g.moveTo(56, 78); g.quadraticCurveTo(60 + Math.sin(f) * 3, 54, 64 + Math.sin(f * 0.7) * 2, 50); g.quadraticCurveTo(70, 62, 72, 78); g.fill();
  }
}

// Outside the window: a blue night with a moon, or a soft day. In winter it snows.
function drawOutside({ g, w, h }, f) {
  const now = new Date(), hour = now.getHours(), night = hour < 7 || hour > 16, winter = [11, 0, 1].includes(now.getMonth());
  const sky = g.createLinearGradient(0, 0, 0, h);
  for (const [k, c] of (night ? [[0, '#1c2350'], [0.7, '#3c3f7a'], [1, '#6d5a88']] : [[0, '#8fc3e8'], [1, '#f6e0bd']])) sky.addColorStop(k, c);
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.fillStyle = night ? '#fff1c2' : '#fff6da'; g.beginPath(); g.arc(w * 0.76, h * 0.26, 11, 0, 7); g.fill();
  if (night) for (let k = 0; k < 16; k++) { g.globalAlpha = 0.4 + 0.6 * Math.abs(Math.sin(f * 0.06 + k)); g.fillRect((k * 53) % w, (k * 29) % (h * 0.6), 1.6, 1.6); }
  g.globalAlpha = 1;
  g.fillStyle = winter ? (night ? '#8d94c4' : '#f4f7fb') : night ? '#26304f' : '#7fa36e';
  g.beginPath(); g.moveTo(0, h * 0.8); g.quadraticCurveTo(w * 0.3, h * 0.62, w * 0.6, h * 0.8); g.quadraticCurveTo(w * 0.8, h * 0.9, w, h * 0.76); g.lineTo(w, h); g.lineTo(0, h); g.fill();
  if (winter) { g.fillStyle = '#ffffff'; for (let k = 0; k < 26; k++) { const y = (k * 37 + f * (0.7 + (k % 4) * 0.22)) % h; g.beginPath(); g.arc(((k * 61) % w) + Math.sin(f * 0.05 + k) * 5, y, 1.3 + (k % 3) * 0.5, 0, 7); g.fill(); } }
}

const FLAME = {
  vertex: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragment: `uniform float time; varying vec2 vUv;
float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec4 a = fract(sin(vec4(i.x + i.y * 57.0, i.x + 1.0 + i.y * 57.0, i.x + (i.y + 1.0) * 57.0, i.x + 1.0 + (i.y + 1.0) * 57.0)) * 43758.5); return mix(mix(a.x, a.y, f.x), mix(a.z, a.w, f.x), f.y); }
void main() {
  vec2 p = vec2(vUv.x * 2.0 - 1.0, vUv.y);
  float lick = n(vec2(p.x * 3.0, p.y * 3.0 - time * 2.6)) * 0.6 + n(vec2(p.x * 7.0, p.y * 6.0 - time * 4.2)) * 0.4;
  float body = 1.0 - abs(p.x) * (1.1 + p.y * 1.5) - p.y * 1.05 + (lick - 0.5) * 0.9;
  float a = smoothstep(0.02, 0.3, body);
  vec3 c = mix(vec3(1.0, 0.28, 0.04), vec3(1.0, 0.8, 0.35), smoothstep(0.2, 0.75, body));
  gl_FragColor = vec4(c * 1.6, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
};

const HALO = {
  vertex: `attribute float size; attribute vec3 glow; varying vec3 vGlow; uniform float scale;
void main() { vGlow = glow; vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; gl_PointSize = min(size * scale / -p.z, 400.0); }`,
  fragment: 'varying vec3 vGlow; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.4); gl_FragColor = vec4(vGlow * a, a * 0.0); }',
};

/* ---------- the world ---------- */

export class World {
  // `stage`: the element to fill. `onPick(found)`: a click on { person } or { room }, or null.
  // `onLost(lost)`: the graphics context was lost (true) or came back (false). `framed`: the page is inside another page.
  constructor(stage, { onPick, still = false, framed = false, onLost = () => {} }) {
    Object.assign(this, { stage, onPick, onLost, still, framed, inside: false, plan: null, ready: false, lost: false, rooms: [], lifts: [], halos: [], trash: [], figures: new Map(), tags: new Map(), bubbles: new Map(), names: new Map(), time: 0, frame: 0, hover: null, covered: 0 });
    this.canvas = stage.querySelector('canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 2.1;
    this.scene = new THREE.Scene();
    this.building = new THREE.Group();
    this.scene.add(this.building);
    peopleLights(this.scene);
    this.camera = new THREE.PerspectiveCamera(21, 1, 1, 400);
    this.look = { yaw: 0, pitch: TILT, dist: 60, at: new THREE.Vector3() };
    this.goal = { yaw: 0, pitch: TILT, dist: 60, at: new THREE.Vector3() };
    this.home = null;                    // the whole building in view
    this.follow = null;                  // a person's id, while the camera goes along with them
    this.words = stage.querySelector('.words');
    this.boards = Object.fromEntries(Object.keys(SCREEN_BACK).map((s) => [s, board(128, 88)]));
    this.screens = Object.fromEntries(Object.entries(this.boards).map(([s, b]) => [s, new THREE.MeshBasicMaterial({ map: b.map, toneMapped: false })]));
    this.screens.off = new THREE.MeshBasicMaterial({ color: '#17131c' });
    this.outside = board(160, 124);
    this.outsidePaint = new THREE.MeshBasicMaterial({ map: this.outside.map, toneMapped: false });
    this.fire = new THREE.ShaderMaterial({ uniforms: { time: { value: 0 } }, vertexShader: FLAME.vertex, fragmentShader: FLAME.fragment, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.glass = new THREE.MeshStandardMaterial({ color: '#ffe8c8', transparent: true, opacity: 0.16, roughness: 0.1, depthWrite: false });
    this.plane = new THREE.PlaneGeometry(1, 1);
    this.arrow = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.24, 4), new THREE.MeshBasicMaterial({ color: '#ffd27a', toneMapped: false }));
    this.arrow.rotation.x = Math.PI;
    this.arrow.visible = false;
    this.scene.add(this.arrow);
    this.listen();
    this.canvas.addEventListener('webglcontextlost', () => { this.lost = true; this.onLost(true); });          // three.js keeps the context's loss from being final
    this.canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.dirty = true; this.onLost(false); });
    this.watcher = new ResizeObserver(() => this.resize());
    this.watcher.observe(stage);
    this.resize();
  }

  // Whether the wheel and the fingers are the office's now (inside a frame, only after stepping in).
  setInside(inside) { this.inside = inside; }

  // Loads the rooms. `progress(share)`: 0 to 1, from the sizes of the files themselves. Can be called again after a failure.
  async load(progress = () => {}) {
    const tally = { sizes: [], done: 0, files: 1, start(n) { return this.sizes.push(n) - 1; }, add(n) { this.done += n; progress(loadShare(this)); } };
    const made = [];
    try {
      let records;
      try { records = JSON.parse(await (await bytes(LOOK + 'rooms.json', tally)).text()); } catch (error) { throw error instanceof SyntaxError ? new Error('look/rooms.json is broken or cut off') : error; }
      if (!Array.isArray(records) || !records.length) throw new Error('look/rooms.json has no rooms in it');
      tally.files = 1 + records.reduce((n, r) => n + (String(r.name).startsWith('office') ? 2 : 1), 0);
      const picture = async (name) => {
        let bitmap;
        try { bitmap = await createImageBitmap(await bytes(`${LOOK}${name}.webp`, tally), { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch (error) { throw /answered|fetched|cut off/.test(error.message) ? error : new Error(`look/${name}.webp is not a picture`); }
        const map = new THREE.Texture(bitmap);
        Object.assign(map, { flipY: false, generateMipmaps: false, minFilter: THREE.LinearFilter, needsUpdate: true });
        made.push(map);
        return map;
      };
      const looks = new Map(await Promise.all(records.map(async (r) => {
        const [light, dark] = await Promise.all([picture(r.name), String(r.name).startsWith('office') ? picture(r.name + '-off') : null]);
        return [r.name, { ...r, geometry: geometryOf(r), light, dark: dark ?? light }];
      })));
      for (const kind of ['corridor', 'lift', 'stairs', 'files', 'coffee', 'you', 'vacant', 'office0', 'lounge0']) if (!looks.has(kind)) throw new Error(`look/rooms.json has no room called ${kind}`);
      this.looks = looks;
    } catch (error) {
      for (const map of made) { map.image?.close?.(); map.dispose(); }
      throw error;
    }
    this.ready = true;
    if (this.plan) { const plan = this.plan; this.plan = null; this.build(plan, this.tintOf); }
  }

  resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h) return;
    this.size = { w, h };
    this.dpr = devicePixelRatio || 1;                               // render() looks again at this: another screen or zoom changes it without changing the size
    this.renderer.setPixelRatio(Math.min(this.dpr, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < 620 ? 12 : 20;                            // from far away on a narrow screen, so that the lower floors are not wider
    this.camera.updateProjectionMatrix();
    if (this.plan) this.frameAll(this.atHome());
    // A new size clears the canvas, and this runs after the loop's drawing step: draw again at once. frameAll() left the camera in its
    // measuring position, so put it back at the look first (dt 0: nothing moves by itself; with reduced motion it goes to its goal, as the next picture does).
    if (this.plan && this.ready && !this.lost) { this.moveCamera(0); this.renderer.render(this.scene, this.camera); }
  }

  /* --- building --- */

  piece(name, x, y, z, wall, rug, lit = 1) {
    const look = this.looks.get(name);
    const material = new THREE.ShaderMaterial({ vertexShader: ROOM_VERTEX, fragmentShader: ROOM_FRAGMENT, uniforms: { light: { value: look.light }, dark: { value: look.dark }, wall: { value: wall }, rug: { value: rug ?? wall }, lit: { value: lit }, time: this.fire.uniforms.time, hover: { value: 0 } } });
    const mesh = new THREE.Mesh(look.geometry, material);
    mesh.position.set(x, y, z);
    this.building.add(mesh);
    const flat = (paint, [cx, cy, cz, w, h, turn = 0], push = 0) => {
      const p = new THREE.Mesh(this.plane, paint);
      p.position.set(x + cx, y + cz, z + DEEP - cy + push); p.scale.set(w, h, 1); p.rotation.y = (turn * Math.PI) / 180;
      this.building.add(p);
      return p;
    };
    for (const spot of look.windows ?? []) flat(this.outsidePaint, spot, 0);
    for (const [fx, fy, fz] of look.flames ?? []) flat(this.fire, [fx, fy - 0.03, fz + 0.28, 0.62, 0.6]);
    if (look.glass) flat(this.glass, look.glass).renderOrder = 3;
    for (const [hx, hy, hz, size, kind] of look.halos ?? []) this.halos.push({ x: x + hx, y: y + hz, z: z + DEEP - hy, size, kind, mesh });
    return { mesh, look, screen: look.screen ? flat(this.screens.off, look.screen) : null };
  }

  // Puts the rooms of a plan together. `tintOf(room)`: the color of whoever an office belongs to.
  build(plan, tintOf) {
    this.tintOf = tintOf;
    if (!this.ready) { this.plan = plan; return; }
    const key = JSON.stringify([new Date().getMonth(), plan.rooms.map((r) => [r.id, r.x, r.y, r.width, r.kind === 'office' ? tintOf(r) : ''])]);   // the month: the tree and the snow
    if (this.plan && this.built === key) {                          // only a sign or a person changed
      this.plan = plan;
      const byId = new Map(plan.rooms.map((r) => [r.id, r]));
      for (const e of this.rooms) e.room = byId.get(e.room.id);
      return;
    }
    this.built = key;
    const before = this.plan && { cols: columns(this.plan), rows: terraces(this.plan) };
    this.plan = plan;
    this.retire();
    this.halos = [];
    this.rooms = [];
    const styles = loungeStyles(plan);
    for (const r of plan.rooms) {
      const at = corner(plan, r), units = Math.max(1, Math.round(r.width / 66));
      const wall = r.kind === 'office' ? wallFor(tintOf(r)) : linear(WALLS[r.kind]);
      const wide = units > 1 && (r.kind === 'meeting' || r.kind === 'servers');
      const entry = { room: r, at, width: r.width * U, pieces: [], lit: 1 };
      for (let k = 0; k < (wide ? 1 : units); k++) {
        let name = r.kind;
        if (r.kind === 'office') name = 'office' + (hash(r.id) % 4);
        if (r.kind === 'meeting' || r.kind === 'servers') name += wide ? 2 : 1;
        if (r.kind === 'lounge') name = 'lounge' + styles.get(r.id)[k];
        entry.pieces.push(this.piece(name, at.x + k * W, at.y, at.z, wall, r.kind === 'office' ? rugFor(tintOf(r)) : null));
      }
      this.rooms.push(entry);
    }
    this.lifts = [];
    const cols = columns(plan), hallWall = linear('#b98a63');
    for (const floor of plan.floors) {
      for (let row = 0; row < rowsOf(floor); row++) {
        const g = terrace(plan, floor, row), y = -g * DROP, z = g * STRIP;
        for (let k = 0; k < cols; k++) this.piece('corridor', HALL * U + k * W, y, z, hallWall);
        const hall = this.piece(row === 0 ? 'lift' : 'stairs', 0, y, z, hallWall);
        if (row === 0) {
          const [lx, ly, lz, lw, lh] = hall.look.lift, paint = new THREE.MeshStandardMaterial({ color: '#d8a65a', roughness: 0.45, metalness: 0.35 });
          const doors = [-1, 1].map((s) => { const d = new THREE.Mesh(new THREE.BoxGeometry(lw / 2 - 0.01, lh, 0.03), paint); d.position.set(lx + (s * lw) / 4, y + lz + lh / 2, z + DEEP - ly); this.building.add(d); return { mesh: d, s, x: d.position.x }; });
          this.lifts.push({ floor, doors, open: 0, width: lw / 2, x: lx, y, z: z + 0.7 });
        }
      }
    }
    this.groundwork(cols, terraces(plan));
    this.glowPoints();
    if (!before || before.cols !== cols || before.rows !== terraces(plan)) this.frameAll(!before || this.atHome());
    this.dirty = true;
  }

  // Takes the building apart. Its shapes, paint and pictures are freed after the next picture, so that
  // the shaders that are painted already stay ready for the next building. Rooms are shared and stay.
  retire() {
    this.trash.push(...this.building.children);
    this.building.clear();
  }

  // Frees what was retired, except what every building uses.
  sweep() {
    const shared = new Set([this.plane, this.fire, this.glass, this.outsidePaint, this.haloPaint, ...Object.values(this.screens), ...[...(this.looks?.values() ?? [])].map((l) => l.geometry)]);
    for (const { geometry, material } of this.trash) {
      geometry && !shared.has(geometry) && geometry.dispose();
      for (const paint of [material].flat()) if (paint && !shared.has(paint)) { paint.map?.dispose(); paint.dispose(); }
    }
    this.trash = [];
  }

  // Nobody and nothing is left: the building goes, and the picture shows an empty stage.
  empty() {
    if (!this.plan) return;
    this.plan = null;
    this.built = null;
    this.rooms = [];
    this.lifts = [];
    this.halos = [];
    this.hover = null;
    this.follow = null;
    this.retire();
    for (const [, own] of this.figures) this.scene.remove(own.person);
    this.figures.clear();
    this.arrow.visible = false;
    for (const map of [this.tags, this.bubbles, this.names]) { for (const [, node] of map) node.remove(); map.clear(); }
    if (!this.lost) this.renderer.render(this.scene, this.camera);     // a blank picture, not the last one
    this.sweep();
  }

  // The house under the rooms, the snow around it, and a few trees.
  groundwork(cols, rows) {
    const wide = HALL * U + cols * W, ground = -(rows - 1) * DROP - 0.75;
    this.brick ??= brickPaint();
    for (let g = 0; g < rows; g++) {
      const y = -g * DROP - 0.14, high = y - ground + 0.4, front = this.brick(wide, high), side = this.brick(STRIP, high), b = new THREE.Mesh(new THREE.BoxGeometry(wide + 0.24, high, STRIP), [side, side, front, front, front, front]);
      b.position.set(wide / 2, y - high / 2, g * STRIP + STRIP / 2 - 0.02);
      this.building.add(b);
      for (const x of [-0.06, wide + 0.06]) {
        const outline = new THREE.Shape([[0, -0.2], [3.06, -0.2], [3.06, 2.28], [1.9, 2.28], [0, 1.12]].map(([a, h]) => new THREE.Vector2(a, h)));
        const end = new THREE.Mesh(new THREE.ExtrudeGeometry(outline, { depth: 0.12, bevelEnabled: false }), this.brick(1, 1, true));
        end.rotation.y = Math.PI / 2;                                // the outline's x runs from the front to the back
        end.position.set(x - 0.06, -g * DROP, g * STRIP + DEEP);
        this.building.add(end);
      }
    }
    const snow = [11, 0, 1].includes(new Date().getMonth()), size = Math.max(wide, rows * STRIP) * 2.2;
    const land = new THREE.Mesh(new THREE.CircleGeometry(size / 2, 48).rotateX(-Math.PI / 2), landPaint(snow));
    land.position.set(wide / 2, ground, (rows * STRIP) / 2);
    this.building.add(land);
    const needles = new THREE.MeshStandardMaterial({ color: '#3f6b4c', roughness: 1 }), white = new THREE.MeshStandardMaterial({ color: snow ? '#f3eef2' : '#4d7c57', roughness: 1 });
    for (let k = 0; k < 14; k++) {
      const side = k % 2 ? 1 : -1, z = rows * STRIP - 1.5 - Math.floor(k / 2) * 3.1 + (k % 3), s = 0.9 + ((k * 7) % 5) * 0.2, x = wide / 2 + side * (wide / 2 + 1.6 + ((k * 5) % 4) * 0.8);
      for (let q = 0; q < 3; q++) {
        const cone = new THREE.Mesh(new THREE.ConeGeometry((0.85 - q * 0.2) * s, 1.0 * s, 12), q === 2 ? white : needles);
        cone.position.set(x, ground + (0.75 + q * 0.6) * s, z);
        this.building.add(cone);
      }
      this.halos.push({ x, y: ground + 1.2 * s, z: z + 0.7 * s, size: 0.5, kind: 0, mesh: null });
    }
  }

  // All lamp halos in one go: soft round points of light.
  glowPoints() {
    const n = this.halos.length, at = new Float32Array(n * 3), size = new Float32Array(n), glow = new Float32Array(n * 3);
    this.halos.forEach((h, i) => { at.set([h.x, h.y, h.z], i * 3); size[i] = h.size * 1.5; });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(at, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    g.setAttribute('glow', new THREE.BufferAttribute(glow, 3));
    this.haloPaint ??= new THREE.ShaderMaterial({ uniforms: { scale: { value: 1 } }, vertexShader: HALO.vertex, fragmentShader: HALO.fragment, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, premultipliedAlpha: true });
    this.haloCloud = new THREE.Points(g, this.haloPaint);
    this.haloCloud.frustumCulled = false;
    this.haloCloud.renderOrder = 4;
    this.building.add(this.haloCloud);
  }

  /* --- the camera --- */

  atHome() { const at = (v) => this.goal.at.distanceTo(v.at) < 0.5 && Math.abs(this.goal.dist - v.dist) < 1; return !this.home || (!this.follow && (at(this.home) || at(this.start))); }

  aim(view) {
    const { yaw, pitch, dist, at } = view, c = this.camera;
    c.position.set(at.x + dist * Math.sin(yaw) * Math.cos(pitch), at.y + dist * Math.sin(pitch), at.z + dist * Math.cos(yaw) * Math.cos(pitch));
    c.lookAt(at);
    c.updateMatrixWorld();
  }

  // Works out from how far away the whole building fits. `go`: also move there.
  frameAll(go) {
    const wide = HALL * U + columns(this.plan) * W, rows = terraces(this.plan), points = [], p = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3();
    for (const x of [-0.2, wide + 0.2]) points.push([x, DROP + 0.15, 0], [x, -(rows - 1) * DROP - 0.5, rows * STRIP]);
    const view = { yaw: 0, pitch: TILT, dist: 60, at: new THREE.Vector3(wide / 2, (-(rows - 1) * DROP) / 2 + 1, (rows * STRIP) / 2) };
    for (let k = 0; k < 14; k++) {
      this.aim(view);
      let [l, r, b, t] = [9, -9, 9, -9];
      for (const q of points) { p.set(...q).project(this.camera); l = Math.min(l, p.x); r = Math.max(r, p.x); b = Math.min(b, p.y); t = Math.max(t, p.y); }
      const tan = Math.tan((this.camera.fov * Math.PI) / 360) * view.dist;
      side.setFromMatrixColumn(this.camera.matrixWorld, 0); up.setFromMatrixColumn(this.camera.matrixWorld, 1);
      view.at.addScaledVector(side, ((l + r) / 2) * tan * this.camera.aspect).addScaledVector(up, ((b + t) / 2) * tan);
      view.dist *= Math.max((r - l) / 2 / 0.97, (t - b) / 2 / 0.95);
    }
    this.home = this.start = view;
    if (this.size.w < 620) {                                         // a phone starts as wide as the building, at the top
      const tan = Math.tan((this.camera.fov * Math.PI) / 360), dist = (wide + 0.5) / (2 * tan * this.camera.aspect);
      const half = (dist * tan - 1.6) / 0.866;
      if (dist < view.dist) this.start = { yaw: 0, pitch: TILT, dist, at: new THREE.Vector3(wide / 2, DROP * 0.5 - half * 0.433, 1 + half * 0.9) };
    }
    if (go && this.moved) this.whole();
    if (go && !this.moved) { Object.assign(this.goal, { yaw: 0, pitch: TILT, dist: this.start.dist }); this.goal.at.copy(this.start.at); this.jump(); }
  }

  whole(now = false) {
    this.follow = null;
    if (!this.home) return;
    Object.assign(this.goal, { yaw: 0, pitch: this.home.pitch, dist: this.home.dist });
    this.goal.at.copy(this.home.at);
    if (now || this.still) this.jump();
  }

  jump() { Object.assign(this.look, { yaw: this.goal.yaw, pitch: this.goal.pitch, dist: this.goal.dist }); this.look.at.copy(this.goal.at); }

  // Goes close to a person and stays with them, or close to a room.
  visit({ person = null, room = null }) {
    this.moved = true;
    this.follow = person;
    const entry = room && this.rooms.find((e) => e.room.id === room);
    if (entry) this.goal.at.set(entry.at.x + entry.width / 2, entry.at.y + 0.85, entry.at.z + 1.4);
    if (!person && !entry) return;
    this.goal.dist = this.distFor(Math.max(4.6, 4.4 / this.camera.aspect));
    this.goal.pitch = 0.5;
    if (person) this.goal.yaw = 0.12;
    if (this.still) this.jump();
  }

  // From how far away this many metres fit from top to bottom.
  distFor(metres) { return metres / (2 * Math.tan((this.camera.fov * Math.PI) / 360)); }

  zoom(factor, x = 0, y = 0) {
    if (!this.plan || !this.home) return;                            // an empty office
    this.moved = true;
    const far = this.home?.dist ?? 60, was = this.goal.dist, now = clamp(was * factor, this.distFor(2.4), far * 1.25);
    this.goal.dist = now;
    if (!this.follow && factor !== 1) {                              // towards the pointer
      const tan = Math.tan((this.camera.fov * Math.PI) / 360) * (was - now);
      const side = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
      this.goal.at.addScaledVector(side, x * tan * this.camera.aspect).addScaledVector(up, y * tan);
      if (now > far * 0.98) this.goal.at.lerp(this.home.at, 0.4);
    }
  }

  move(dx, dy) {
    if (!this.plan) return;
    this.moved = true;
    this.follow = null;
    const tan = (Math.tan((this.camera.fov * Math.PI) / 360) * this.goal.dist * 2) / this.size.h;
    const side = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    this.goal.at.addScaledVector(side, -dx * tan);                   // up and down along the terraces, so that the rooms keep their size
    const down = (-dy * tan) / 0.866, rows = terraces(this.plan), wide = HALL * U + columns(this.plan) * W;
    this.goal.at.y -= down * 0.433; this.goal.at.z += down * 0.9;
    this.goal.at.clamp(new THREE.Vector3(-1, -rows * DROP - 1, -2), new THREE.Vector3(wide + 1, 4, rows * STRIP + 2));
  }

  turn(dx, dy) {
    this.moved = true;
    this.goal.yaw = clamp(this.goal.yaw - dx * 0.006, -0.78, 0.78);
    this.goal.pitch = clamp(this.goal.pitch + dy * 0.005, 0.22, 1.15);
  }

  listen() {
    const c = this.canvas, touches = new Map();
    let dragged = 0, pinch = null;
    const spread = () => { const [a, b] = [...touches.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    c.addEventListener('pointerdown', (e) => { touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (touches.size === 1) dragged = 0; pinch = touches.size === 2 ? spread() : null; if (e.pointerType === 'mouse') c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => {
      const t = touches.get(e.pointerId);
      if (!t) { if (e.pointerType === 'mouse') this.point(e); return; }
      const dx = e.clientX - t.x, dy = e.clientY - t.y;
      dragged += Math.abs(dx) + Math.abs(dy);
      t.x = e.clientX; t.y = e.clientY;
      if (!dragIsOurs({ framed: this.framed, inside: this.inside, pointerType: e.pointerType })) return;   // in a frame a swipe belongs to the page around it
      if (touches.size === 2 && pinch) { const now = spread(); this.zoom(pinch.d / Math.max(1, now.d)); this.move(now.x - pinch.x, now.y - pinch.y); pinch = now; return; }
      if (dragged < 5) return;
      if (e.buttons & 6 || e.shiftKey || e.pointerType !== 'mouse') this.move(dx, dy); else this.turn(dx, dy);
    });
    const up = (e) => { const was = touches.delete(e.pointerId); pinch = null; if (was && e.type === 'pointerup' && dragged < 8 && touches.size === 0 && e.button === 0) this.onPick(this.hit(e)); };
    for (const kind of ['pointerup', 'pointercancel']) c.addEventListener(kind, up);
    c.addEventListener('pointerleave', () => { this.hover = null; });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      if (!wheelIsOurs({ framed: this.framed, inside: this.inside, ctrl: e.ctrlKey, pageScrolls: document.documentElement.scrollHeight > innerHeight + 4 })) return;   // the page (or the page around us) scrolls: let it
      e.preventDefault();
      const box = c.getBoundingClientRect();
      this.zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0016), ((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
    }, { passive: false });
    c.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-40, 0], ArrowRight: [40, 0], ArrowUp: [0, -30], ArrowDown: [0, 30] }[e.key];
      if (step) { this.turn(...step); e.preventDefault(); }
      if (e.key === '+' || e.key === '=') this.zoom(0.85);
      if (e.key === '-') this.zoom(1.18);
      if (e.key === '0') this.whole();
    });
  }

  point(e) { const found = this.hit(e); this.hover = found; this.canvas.style.cursor = found ? 'pointer' : 'grab'; }

  // What is under the pointer: the nearest person, or else the room.
  hit(e) {
    if (!this.plan || !this.ready) return null;
    const box = this.canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    let near = null;
    for (const f of this.figures.values()) {
      const a = this.onScreen(f.person.position.x, f.person.position.y + 0.1, f.person.position.z), b = this.onScreen(f.person.position.x, f.person.position.y + 1.35, f.person.position.z), r = Math.max(9, (a.y - b.y) * 0.3);
      if (x > b.x - r && x < b.x + r && y > b.y - r * 0.6 && y < a.y + 4 && (!near || a.depth < near.depth)) near = { person: f.id, depth: a.depth };
    }
    if (near) return near;
    const ray = new THREE.Raycaster(), spot = new THREE.Vector3(), volume = new THREE.Box3();
    ray.setFromCamera(new THREE.Vector2((x / box.width) * 2 - 1, 1 - (y / box.height) * 2), this.camera);
    let best = null;
    for (const e2 of this.rooms) {
      volume.min.set(e2.at.x, e2.at.y, e2.at.z); volume.max.set(e2.at.x + e2.width, e2.at.y + 2.28, e2.at.z + DEEP);
      if (!ray.ray.intersectBox(volume, spot)) continue;
      const far = spot.distanceTo(this.camera.position);
      if (!best || far < best.far) best = { room: e2.room, far };
    }
    return best;
  }

  onScreen(x, y, z) {
    const p = (this.point3 ??= new THREE.Vector3()).set(x, y, z).project(this.camera);
    return { x: ((p.x + 1) / 2) * this.size.w, y: ((1 - p.y) / 2) * this.size.h, depth: p.z };
  }

  /* --- every frame --- */

  // `figures`: Crew.figures(). `info`: { styleOf(person), lit(roomId), stateOf(room), tag(room), nameOf(person), chosen: { person, room } }.
  render(figures, info, seconds) {
    if (!this.plan || !this.ready || !this.size) return;
    if ((devicePixelRatio || 1) !== this.dpr) this.resize();
    const dt = Math.min(0.25, seconds - this.time || 0.016);
    this.time = seconds;
    this.frame = Math.floor(seconds * 8);
    this.movePeople(figures, info, dt);
    this.moveRooms(info, dt);
    this.moveCamera(dt);
    this.writeWords(figures, info);
    if (this.lost) return;                                          // nothing to draw on until the browser brings the context back
    this.renderer.render(this.scene, this.camera);
    this.sweep();
  }

  // Frees everything and lets go of the graphics context. The World can't be used after this.
  dispose() {
    this.empty();
    this.retire();
    this.sweep();
    this.watcher.disconnect();
    for (const look of this.looks?.values() ?? []) { look.geometry.dispose(); look.light.dispose(); if (look.dark !== look.light) look.dark.dispose(); }
    for (const board of [...Object.values(this.boards), this.outside]) board.map.dispose();
    for (const paint of [...Object.values(this.screens), this.outsidePaint, this.fire, this.glass, this.arrow.material]) paint.dispose();
    for (const geometry of [this.plane, this.arrow.geometry]) geometry.dispose();
    this.haloPaint?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.ready = false;
  }

  movePeople(figures, info, dt) {
    const here = new Set();
    for (const f of figures) {
      here.add(f.id);
      const style = info.styleOf(f.person), key = JSON.stringify(style);
      let own = this.figures.get(f.id);
      if (!own || own.key !== key) {
        if (own) this.scene.remove(own.person);
        own = { id: f.id, key, person: new Person(style), was: own?.was ?? null, turn: own?.turn ?? null, grow: own ? 1 : 0 };
        this.figures.set(f.id, own);
        this.scene.add(own.person);
      }
      const at = place(this.plan, f.x, f.y), raise = sits(this.plan, f), seated = raise !== null;
      const went = own.was ? Math.hypot(at.x - own.was.x, at.z - own.was.z) : 0, far = went > 1.5;
      let aim = heading(this.plan, f);
      if (f.moving && went > 0.0005 && !far) own.way = Math.atan2(at.x - own.was.x, at.z - own.was.z);
      if (f.moving) aim = own.way ?? aim;
      if (own.turn === null || far || this.still) own.turn = aim;
      let bend = aim - own.turn;
      bend = Math.atan2(Math.sin(bend), Math.cos(bend));
      own.turn += bend * (1 - Math.exp(-dt * 9));
      own.was = at;
      own.grow = this.still ? 1 : Math.min(1, own.grow + dt * 2.5);
      const p = own.person;
      p.position.set(at.x, at.y, at.z);
      p.rotation.y = own.turn;
      p.scale.setScalar(0.4 + 0.6 * own.grow);
      p.pose(poseOf(f, this.time, p.seed, seated), { t: this.time, dt, pace: far ? 0 : went, carry: f.seated ? null : f.carrying, seated, still: this.still, low: -(raise ?? 0) });
    }
    for (const [id, own] of this.figures) if (!here.has(id)) { this.scene.remove(own.person); this.figures.delete(id); }
    for (const l of this.lifts) {
      const near = [...this.figures.values()].some(({ was }) => was && Math.abs(was.x - l.x) < 0.7 && Math.abs(was.z - l.z) < 0.9 && Math.abs(was.y - l.y) < 0.5);
      l.open += ((near ? 1 : 0) - l.open) * (this.still ? 1 : 1 - Math.exp(-dt * 5));
      for (const d of l.doors) d.mesh.position.x = d.x + d.s * l.open * l.width * 0.86;
    }
    const chosen = info.chosen.person && this.figures.get(info.chosen.person);
    this.arrow.visible = Boolean(chosen);
    if (chosen) { const p = chosen.person.position; this.arrow.position.set(p.x, p.y + 1.95 + (this.still ? 0 : Math.sin(this.time * 4) * 0.06), p.z); this.arrow.rotation.y = this.still ? 0 : this.time; }
    if (this.follow) { const own = this.figures.get(this.follow); if (own) this.goal.at.set(own.was.x, own.was.y + 0.8, own.was.z); else this.follow = null; }
  }

  moveRooms(info, dt) {
    const glow = this.haloCloud.geometry.attributes.glow, flicker = this.still ? 1 : 0.86 + 0.14 * Math.sin(this.time * 11) * Math.sin(this.time * 7.3);
    const drawn = new Set(), fresh = this.frame !== this.drawnFrame;
    for (const e of this.rooms) {
      const office = e.room.kind === 'office', want = !office || info.lit(e.room.id) ? 1 : 0;
      e.lit += (want - e.lit) * (this.still ? 1 : 1 - Math.exp(-dt * 4));
      const under = this.hover?.room?.id === e.room.id || info.chosen.room === e.room.id;
      for (const p of e.pieces) {
        const u = p.mesh.material.uniforms;
        u.lit.value = e.lit;
        u.hover.value += ((under && (office || e.room.kind === 'vacant') ? 1 : 0) - u.hover.value) * Math.min(1, dt * 10);
        p.mesh.userData.lit = e.lit;
        if (p.screen) { const state = want ? info.screenOf(e.room) : 'off'; p.screen.material = this.screens[state] ?? this.screens.away; if (state !== 'off') drawn.add(this.boards[state] ? state : 'away'); }
      }
    }
    this.halos.forEach((h, i) => { const k = (h.mesh?.userData.lit ?? 1) * (h.kind ? 0.5 * flicker : 0.3); glow.setXYZ(i, k, k * (h.kind ? 0.42 : 0.62), k * (h.kind ? 0.12 : 0.28)); });
    glow.needsUpdate = true;
    this.haloPaint.uniforms.scale.value = (this.size.h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.fire.uniforms.time.value = this.still ? 1 : this.time;
    if (!fresh || (this.still && this.drawnFrame !== undefined && !this.dirty && [...drawn].every((s) => this.boards[s].painted))) return;
    this.drawnFrame = this.frame;
    this.dirty = false;
    for (const s of drawn) { drawScreen(this.boards[s], s, this.still ? 0 : this.frame); this.boards[s].painted = this.boards[s].map.needsUpdate = true; }
    drawOutside(this.outside, this.still ? 0 : this.frame);
    this.outside.map.needsUpdate = true;
  }

  moveCamera(dt) {
    const k = this.still ? 1 : 1 - Math.exp(-dt * 6), { look, goal } = this;
    look.yaw += (goal.yaw - look.yaw) * k; look.pitch += (goal.pitch - look.pitch) * k; look.dist += (goal.dist - look.dist) * k;
    look.at.lerp(goal.at, k);
    const want = this.covered * this.size.h;                          // the card covers the lower part: look a little lower
    this.shift = (this.shift ?? 0) + (want - (this.shift ?? 0)) * k;
    if (Math.abs(this.shift) > 0.5) this.camera.setViewOffset(this.size.w, this.size.h, 0, this.shift, this.size.w, this.size.h); else if (this.camera.view) this.camera.clearViewOffset();
    this.aim(look);
  }

  /* --- names and bubbles: real text over the picture --- */

  label(map, key, className, parts = 1) {
    let node = map.get(key);
    if (!node) {
      node = document.createElement('div');
      node.className = className;
      for (let k = 0; k < parts; k++) node.append(document.createElement(k ? 'span' : parts > 1 ? 'i' : 'span'));
      this.words.append(node);
      map.set(key, node);
    }
    return node;
  }

  writeWords(figures, info) {
    const live = new Set(), put = (node, x, y) => { node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; };
    for (const e of this.rooms) {
      const tag = info.tag(e.room);
      if (!tag) continue;
      const a = this.onScreen(e.at.x + 0.08, e.at.y + 2.3, e.at.z + 0.06), b = this.onScreen(e.at.x + e.width - 0.08, e.at.y + 2.3, e.at.z + 0.06), wide = Math.abs(b.x - a.x);
      const node = this.label(this.tags, e.room.id, 'tag', 2), name = node.lastChild, shown = wide > 84 && a.x > -wide && a.x < this.size.w && a.y > 0 && a.y < this.size.h;
      live.add(node);
      node.hidden = !shown;
      if (!shown) continue;
      const text = wide < 130 ? tag.text.replace(/^claude: /, '') : tag.text;
      if (name.textContent !== text) name.textContent = text;
      node.className = `tag ${tag.state ?? 'room'}${tag.chosen ? ' on' : ''}`;
      node.style.maxWidth = Math.round(wide) + 'px';
      put(node, Math.min(a.x, b.x), a.y);
    }
    const placed = [];                                                // names already written, so that the next one goes below
    for (const f of [...figures].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const own = this.figures.get(f.id), p = own.person.position, top = this.onScreen(p.x, p.y + (f.doing === 'waiting' ? 1.75 : 1.62), p.z), feet = this.onScreen(p.x, p.y, p.z), size = feet.y - top.y;
      const kind = f.moving ? null : f.doing === 'waiting' ? '!' : f.doing === 'thinking' ? '…' : f.doing === 'idle' && f.place === 'visit' ? 'Hi!' : null;
      if (kind && size > 34) { const node = this.label(this.bubbles, f.id, 'bubble'); live.add(node); node.className = `bubble ${f.doing}`; if (node.textContent !== kind) node.firstChild.textContent = kind; put(node, top.x, top.y); }
      if (f.seated || size < 40) continue;
      const node = this.label(this.names, f.id, 'name'), name = info.nameOf(f.person);
      live.add(node);
      if (node.textContent !== name) { node.firstChild.textContent = name; node.wide = node.firstChild.offsetWidth / 2 + 3; }
      let y = feet.y;
      for (const q of placed) if (Math.abs(q.x - feet.x) < q.wide + node.wide && Math.abs(q.y - y) < 21) y = q.y + 21;
      placed.push({ x: feet.x, y, wide: node.wide });
      put(node, feet.x, y);
    }
    for (const map of [this.tags, this.bubbles, this.names]) for (const [key, node] of map) if (!live.has(node)) { node.remove(); map.delete(key); }
  }
}

// What somebody's body does. On a break at their own desk they read, sip, nap or just sit, in turns.
function poseOf(f, t, seed, seated) {
  if (f.moving) return 'walk';
  if (f.doing === 'waiting') return 'hand';
  if (f.place === 'coffee') return 'sip';
  if (seated) {
    if (f.doing === 'typing' || f.doing === 'working') return 'typing';
    if (f.doing === 'reading') return 'reading';
    if (f.doing === 'thinking') return 'thinking';
    return ['reading', 'sip', 'sit', 'reading', 'nap', 'sip'][Math.floor(t / 16 + seed) % 6];
  }
  return ['files', 'meeting', 'servers'].includes(f.place) ? 'use' : 'stand';
}

/* ---------- the outside of the house ---------- */

function brickPaint() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#54312a'; g.fillRect(0, 0, 128, 64);
  for (let r = 0; r < 4; r++) for (let k = -1; k < 4; k++) { g.fillStyle = ['#87503f', '#7c4839', '#915944', '#80493b'][(r * 3 + k + 4) % 4]; g.fillRect(k * 32 + (r % 2) * 16 + 1, r * 16 + 1, 30, 14); }
  return (wide, high, tight = false) => {
    const map = new THREE.CanvasTexture(c);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.colorSpace = THREE.SRGBColorSpace;
    map.repeat.set(tight ? 1.2 : Math.round(wide / 0.8), tight ? 2.4 : Math.max(1, Math.round(high / 0.4)));
    return new THREE.MeshStandardMaterial({ map, roughness: 1 });
  };
}

function landPaint(snow) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d'), fade = g.createRadialGradient(128, 128, 30, 128, 128, 128), rgb = snow ? '222,204,220' : '104,132,92';
  fade.addColorStop(0, `rgba(${rgb},1)`); fade.addColorStop(0.55, `rgba(${rgb},.75)`); fade.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = fade; g.fillRect(0, 0, 256, 256);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
}

export { COLORS };
