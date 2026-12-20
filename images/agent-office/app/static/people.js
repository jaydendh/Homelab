// The people of the office in 3D. A person is built from a "style": { color, hat, hair, skin } (what
// look() in scene.js returns), and is moved by pose(). Sizes are metres; a person looks toward +z.

import * as THREE from './vendor/three.js';

export const COLORS = { red: '#d9503f', orange: '#ee9433', yellow: '#e3b93a', green: '#57a36c', cyan: '#45b3bd', blue: '#4b86cf', purple: '#8f70d0', pink: '#e27fa8', clay: '#cf6d4c' };
export const HATS = { none: 'Nothing', cap: 'Cap', helmet: 'Helmet', glasses: 'Glasses', graduation: 'Graduation hat', beanie: 'Beanie', headphones: 'Headphones', crown: 'Crown', chef: 'Chef hat', bow: 'Bow' };
// The color of a name, or clay for one we don't know ('__proto__' included).
export const colorOf = (name) => (Object.hasOwn(COLORS, name) ? COLORS[name] : COLORS.clay);
const HAIR = ['#4a3021', '#2a2126', '#8a5a2b', '#d0a050', '#6b4470', '#a84a2f'];
const SKIN = ['#f6cfae', '#dda57c', '#b07550', '#80513a'];

const HIP = 0.34, SHOULDER = 0.72, HEAD = 1.1;

/* ---------- materials and shapes that everyone shares ---------- */

const kept = new Map();
const keep = (key, make) => { if (!kept.has(key)) kept.set(key, make()); return kept.get(key); };
const paint = (color, rough = 0.75, glow = 0) => keep(`m ${color} ${rough} ${glow}`, () => new THREE.MeshStandardMaterial({ color, roughness: rough, emissive: glow ? color : '#000000', emissiveIntensity: glow }));
const sphere = () => keep('sphere', () => new THREE.SphereGeometry(1, 28, 20));
const half = () => keep('half', () => new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2));
const stick = () => keep('stick', () => new THREE.CylinderGeometry(1, 1, 1, 16));
const block = () => keep('block', () => new THREE.BoxGeometry(1, 1, 1));
const ring = (thin) => keep('ring' + thin, () => new THREE.TorusGeometry(1, thin, 10, 36));
const arc = (thin, angle) => keep(`arc${thin} ${angle}`, () => new THREE.TorusGeometry(1, thin, 8, 28, angle));
const turned = (key, outline) => keep('turned' + key, () => new THREE.LatheGeometry(outline.map(([r, y]) => new THREE.Vector2(r, y)), 28));

function mesh(parent, geometry, material, at = [0, 0, 0], size = 1, turn = [0, 0, 0]) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(...at);
  if (Array.isArray(size)) m.scale.set(...size); else m.scale.setScalar(size);
  m.rotation.set(...turn);
  parent.add(m);
  return m;
}

const UP = new THREE.Vector3(0, 1, 0), along = new THREE.Vector3(), from = new THREE.Vector3(), to = new THREE.Vector3();

// Stretches a stick from a to b: that is how an arm or a leg reaches for something.
function reach(stickMesh, a, b, r) {
  along.subVectors(b, a);
  const long = along.length();
  stickMesh.position.copy(a).addScaledVector(along, 0.5);
  stickMesh.quaternion.setFromUnitVectors(UP, along.divideScalar(long || 1));
  stickMesh.scale.set(r, long, r);
}

/* ---------- hats ---------- */

function putHat(head, kind) {
  if (kind === 'cap') {
    mesh(head, half(), paint('#33609a'), [0, 0.1, -0.06], [0.365, 0.34, 0.365], [-0.12, 0, 0]);
    mesh(head, sphere(), paint('#274a78'), [0, 0.13, 0.27], [0.23, 0.02, 0.2], [0.16, 0, 0]);
    mesh(head, sphere(), paint('#f6ead2'), [0, 0.26, 0.2], [0.09, 0.08, 0.05], [-0.6, 0, 0]);
  }
  if (kind === 'helmet') {
    const yellow = paint('#ffc53a', 0.35);
    mesh(head, half(), yellow, [0, 0.13, -0.05], [0.37, 0.3, 0.37], [-0.14, 0, 0]);
    mesh(head, sphere(), yellow, [0, 0.14, -0.01], [0.41, 0.03, 0.42], [-0.14, 0, 0]);
    mesh(head, stick(), yellow, [0, 0.42, -0.08], [0.04, 0.34, 0.04], [Math.PI / 2 - 0.14, 0, 0]);
  }
  if (kind === 'glasses') {
    const dark = paint('#3a2a24', 0.4);
    for (const s of [-1, 1]) {
      mesh(head, ring(0.15), dark, [s * 0.118, -0.02, 0.305], [0.09, 0.09, 0.09], [0, s * 0.3, 0]);
      mesh(head, stick(), dark, [s * 0.27, 0, 0.17], [0.011, 0.26, 0.011], [Math.PI / 2, 0, s * 0.42]);
    }
    mesh(head, stick(), dark, [0, 0, 0.325], [0.011, 0.07, 0.011], [0, 0, Math.PI / 2]);
  }
  if (kind === 'graduation') {
    const dark = paint('#2f3142', 0.8), gold = paint('#e8b84a', 0.5);
    mesh(head, half(), dark, [0, 0.12, -0.05], [0.35, 0.26, 0.35]);
    mesh(head, block(), dark, [0, 0.39, -0.05], [0.72, 0.03, 0.72], [0.06, Math.PI / 4, 0]);
    mesh(head, sphere(), gold, [0, 0.41, -0.05], 0.03);
    mesh(head, stick(), gold, [0.25, 0.4, 0.1], [0.008, 0.34, 0.008], [0, -0.6, Math.PI / 2]);
    mesh(head, stick(), gold, [0.39, 0.29, 0.19], [0.022, 0.2, 0.022]);
  }
  if (kind === 'beanie') {
    mesh(head, half(), paint('#b8473a', 0.95), [0, 0.1, -0.05], [0.365, 0.36, 0.36], [-0.14, 0, 0]);
    mesh(head, ring(0.16), paint('#f3e6cf', 0.95), [0, 0.12, -0.05], [0.345, 0.34, 0.36], [Math.PI / 2 - 0.14, 0, 0]);
    mesh(head, sphere(), paint('#f3e6cf', 0.95), [0, 0.48, -0.1], 0.085);
  }
  if (kind === 'headphones') {
    mesh(head, arc(0.1, Math.PI), paint('#3a2f35', 0.5), [0, 0.03, -0.03], [0.37, 0.39, 0.37]);
    for (const s of [-1, 1]) mesh(head, sphere(), paint('#d9503f', 0.5), [s * 0.36, -0.02, -0.01], [0.06, 0.11, 0.1]);
  }
  if (kind === 'crown') {
    const gold = paint('#f0bd45', 0.3);
    mesh(head, turned('crown', [[0.2, 0], [0.235, 0], [0.26, 0.13], [0.23, 0.13], [0.2, 0]]), gold, [0, 0.27, -0.05], 1, [-0.1, 0, 0]);
    for (let k = 0; k < 6; k++) { const a = (k * Math.PI) / 3 + Math.PI / 6; mesh(head, keep('spike', () => new THREE.ConeGeometry(0.055, 0.13, 8)), gold, [Math.sin(a) * 0.24, 0.45, -0.07 + Math.cos(a) * 0.24]); mesh(head, sphere(), paint('#d9503f', 0.3), [Math.sin(a) * 0.255, 0.34, -0.055 + Math.cos(a) * 0.255], 0.025); }
  }
  if (kind === 'chef') {
    const white = paint('#fbf4e6', 0.9);
    mesh(head, stick(), white, [0, 0.31, -0.05], [0.235, 0.18, 0.235], [-0.08, 0, 0]);
    for (let k = 0; k < 6; k++) { const a = (k * Math.PI) / 3; mesh(head, sphere(), white, [Math.sin(a) * 0.15, 0.46, -0.06 + Math.cos(a) * 0.15], [0.15, 0.12, 0.15]); }
    mesh(head, sphere(), white, [0, 0.52, -0.06], [0.17, 0.12, 0.17]);
  }
  if (kind === 'bow') {
    for (const s of [-1, 1]) mesh(head, sphere(), paint('#ea6f9a', 0.7), [0.17 + s * 0.1, 0.33, 0.05], [0.1, 0.075, 0.045], [0, 0, s * 0.45 - 0.35]);
    mesh(head, sphere(), paint('#c44d7a', 0.7), [0.17, 0.33, 0.07], 0.045);
  }
}

/* ---------- a person ---------- */

export class Person extends THREE.Group {
  constructor(style) {
    super();
    const shirt = new THREE.Color(colorOf(style.color));
    const knit = paint('#' + shirt.getHexString(), 0.9), trim = paint('#' + shirt.clone().offsetHSL(0, -0.05, 0.1).getHexString(), 0.95);
    const skin = paint(SKIN[style.skin % SKIN.length], 0.6), hair = paint(HAIR[style.hair % HAIR.length], 0.8), trousers = paint('#4a4356', 0.9), shoe = paint('#5b3a2a', 0.6);
    this.body = new THREE.Group();
    this.add(this.body);

    mesh(this.body, turned('jumper', [[0, 0.3], [0.17, 0.3], [0.215, 0.34], [0.222, 0.42], [0.2, 0.56], [0.165, 0.7], [0.12, 0.79], [0, 0.8]]), knit);
    mesh(this.body, ring(0.17), trim, [0, 0.35, 0], [0.2, 0.2, 0.2], [Math.PI / 2, 0, 0]);
    mesh(this.body, ring(0.3), trim, [0, 0.785, 0], [0.11, 0.11, 0.13], [Math.PI / 2, 0, 0]);

    this.head = new THREE.Group();
    this.head.position.y = HEAD;
    this.body.add(this.head);
    mesh(this.head, sphere(), skin, [0, 0, 0], [0.33, 0.31, 0.31]);
    const hat = Object.hasOwn(HATS, style.hat) ? style.hat : 'none';                // a hat we don't know is no hat
    const hatless = hat === 'none' || hat === 'glasses' || hat === 'bow' || hat === 'headphones';
    mesh(this.head, sphere(), hair, [0, 0.075, -0.075], [0.345, 0.32, 0.325]);
    if (style.hair % 3 === 0) for (const s of [-1, 1]) mesh(this.head, sphere(), hair, [s * 0.27, -0.12, -0.1], [0.11, 0.2, 0.16]);          // long at the sides
    if (style.hair % 3 === 1 && hatless) mesh(this.head, sphere(), hair, [0, 0.4, -0.13], [0.13, 0.12, 0.13]);                            // a bun
    if (hatless || hat === 'crown') mesh(this.head, sphere(), hair, [style.hair % 2 ? 0.09 : -0.09, 0.2, 0.17], [0.2, 0.1, 0.12], [0.5, 0, style.hair % 2 ? -0.25 : 0.25]);   // a fringe
    const dark = paint('#2a1d1c', 0.25), shine = paint('#ffffff', 0.4, 0.5);
    this.eyes = new THREE.Group();
    this.eyes.position.set(0, -0.02, 0);
    this.head.add(this.eyes);
    for (const s of [-1, 1]) {
      mesh(this.head, sphere(), skin, [s * 0.325, -0.03, 0], [0.05, 0.075, 0.06]);
      mesh(this.eyes, sphere(), dark, [s * 0.115, 0, 0.285], [0.042, 0.06, 0.028]);
      mesh(this.eyes, sphere(), shine, [s * 0.104, 0.022, 0.31], [0.014, 0.018, 0.008]);
      const cheek = keep('cheek', () => new THREE.MeshStandardMaterial({ color: '#f0806c', roughness: 0.9, transparent: true, opacity: 0.5 }));
      mesh(this.head, sphere(), cheek, [s * 0.19, -0.11, 0.235], [0.05, 0.03, 0.025]);
    }
    mesh(this.head, arc(0.17, Math.PI * 0.7), paint('#7a352c', 0.6), [0, -0.085, 0.292], [0.055, 0.05, 0.05], [0, 0, Math.PI * 1.15]);
    putHat(this.head, hat);

    this.arms = [-1, 1].map((s) => ({ s, sleeve: mesh(this.body, stick(), knit), joint: mesh(this.body, sphere(), knit, [s * 0.175, SHOULDER, 0], 0.07), cuff: mesh(this.body, sphere(), trim, [0, 0, 0], 0.07), hand: mesh(this.body, sphere(), skin, [0, 0, 0], 0.072), at: new THREE.Vector3(s * 0.27, 0.42, 0.04) }));
    this.legs = [-1, 1].map((s) => ({ s, thigh: mesh(this, stick(), trousers), shin: mesh(this, stick(), trousers), hip: mesh(this, sphere(), trousers, [0, 0, 0], 0.088), knee: mesh(this, sphere(), trousers, [0, 0, 0], 0.08), shoe: mesh(this, sphere(), shoe, [0, 0, 0], [0.083, 0.062, 0.13]), at: new THREE.Vector3(s * 0.1, 0.07, 0.04), bend: new THREE.Vector3(s * 0.1, 0.2, 0.06) }));
    for (const part of this.children) part.castShadow = true;
    this.shade = mesh(this, keep('shadow', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), keep('shadowPaint', softShadow), [0, 0.03, 0], [0.95, 1, 0.8]);
    this.shade.renderOrder = 1;
    this.things = {};
    this.sit = 0;
    this.phase = 0;
    this.seed = (style.hair * 7 + style.skin * 13 + (style.color?.length ?? 0) * 5 + (style.hat?.length ?? 0) * 3) % 17;
  }

  // What they carry is made the first time they need it.
  thing(kind) {
    if (this.things[kind]) return this.things[kind];
    const g = new THREE.Group(), cream = paint('#fbf3e2', 0.9);
    if (kind === 'folder') { mesh(g, block(), paint('#e6b654', 0.8), [0, 0, 0], [0.32, 0.24, 0.03]); mesh(g, block(), cream, [0, 0.03, 0.004], [0.28, 0.22, 0.03]); }
    if (kind === 'paper') { mesh(g, block(), cream, [0, 0, 0], [0.27, 0.33, 0.012]); for (let k = 0; k < 4; k++) mesh(g, block(), paint('#a08d78'), [-0.02, 0.1 - k * 0.06, 0.008], [0.17 - k * 0.02, 0.014, 0.004]); }
    if (kind === 'mug') { mesh(g, turned('mug', [[0, 0], [0.055, 0], [0.065, 0.12], [0.054, 0.12], [0.05, 0.1], [0, 0.1]]), paint('#d9503f', 0.5), [0, -0.05, 0]); mesh(g, stick(), paint('#5a3522'), [0, 0.045, 0], [0.052, 0.004, 0.052]); }
    if (kind === 'book') { for (const s of [-1, 1]) { mesh(g, block(), paint('#8a3f34', 0.8), [s * 0.1, 0, -0.012], [0.2, 0.27, 0.014], [0, -s * 0.35, 0]); mesh(g, block(), cream, [s * 0.095, 0, 0.006], [0.18, 0.25, 0.02], [0, -s * 0.35, 0]); } }
    this.body.add(g);
    return (this.things[kind] = g);
  }

  // Moves towards a pose. `name`: walk, stand, use (at a shelf or board), hand (raised), typing, reading,
  // thinking, sit, sip. `pace`: metres walked since the last time. `t`: seconds. `still`: reduce motion.
  pose(name, { t, dt, pace = 0, carry = null, seated = false, still = false, low = 0 }) {
    const ease = still || dt > 0.3 ? 1 : 1 - Math.exp(-dt * 11), me = t + this.seed * 1.7, wave = (speed, size = 1) => (still ? 0 : Math.sin(me * speed) * size);
    this.sit += ((seated ? 1 : 0) - this.sit) * ease;
    this.phase += pace * 5.2;
    const step = name === 'walk' && !still ? Math.sin(this.phase) : 0, lift = name === 'walk' && !still ? Math.abs(Math.cos(this.phase)) * 0.035 : 0;
    this.body.position.y = lift + wave(1.7, 0.004) - this.sit * low;
    this.body.rotation.x = name === 'walk' ? 0.05 : name === 'typing' ? 0.07 : 0;
    this.body.rotation.z = step * 0.035;

    const hold = name === 'reading' ? 'book' : name === 'sip' ? 'mug' : carry;
    for (const [kind, thing] of Object.entries(this.things)) thing.visible = kind === hold;
    if (hold) {
      const thing = this.thing(hold), sip = hold === 'mug' ? Math.max(0, wave(0.55)) ** 6 : 0;
      thing.visible = true;
      if (hold === 'mug') thing.position.set(0.12 - sip * 0.1, 0.58 + sip * 0.36, 0.33 + sip * 0.02); else thing.position.set(0, hold === 'book' ? 0.62 : 0.6, hold === 'book' ? 0.36 : 0.32);
      thing.rotation.set(hold === 'mug' ? -sip * 0.5 : hold === 'book' ? -0.75 : -0.35, 0, 0);
      if (hold === 'mug') this.sip = sip;
    }

    for (const arm of this.arms) {
      const { s } = arm;
      to.set(s * (0.265 + wave(1.7, 0.004)), 0.43, 0.03);                                             // hanging down
      if (name === 'walk') to.set(s * 0.26, 0.46, -s * step * 0.2 + 0.02);
      if (hold === 'mug') { if (s > 0) to.set(0.17 - this.sip * 0.08, 0.56 + this.sip * 0.36, 0.3); } else if (hold) to.set(s * 0.15, 0.55, 0.3);
      if (name === 'typing') to.set(s * 0.14, 0.6 + (still ? 0 : Math.max(0, Math.sin(me * 13 + s * 1.6)) * 0.03), 0.44);
      if (name === 'sit' || name === 'nap') to.set(s * 0.16, 0.5, 0.26);
      if (name === 'thinking' && s > 0) to.set(0.1, 0.83, 0.29);
      if (name === 'thinking' && s < 0) to.set(0.06, 0.6, 0.27);
      if (name === 'use' && s > 0) to.set(0.2 + wave(2.3, 0.1), 0.98 + wave(3.1, 0.07), 0.36);
      if (name === 'hand' && s > 0) to.set(0.4 + wave(7, 0.09), 1.28, 0.05);
      arm.at.lerp(to, ease);
      from.set(s * 0.175, SHOULDER, 0);
      reach(arm.sleeve, from, arm.at, 0.064);
      arm.cuff.position.lerpVectors(from, arm.at, 0.86);
      arm.hand.position.copy(arm.at);
    }
    for (const leg of this.legs) {
      const { s } = leg, hipY = HIP - this.sit * low + lift;
      to.set(s * 0.1, 0.065 + Math.max(0, s * Math.cos(this.phase)) * (name === 'walk' && !still ? 0.07 : 0), s * step * 0.21 + 0.03);
      if (seated) to.set(s * 0.12, 0.065 + wave(0.9, 0.004), 0.4);
      leg.at.lerp(to, ease);
      to.set(s * 0.1, (hipY + leg.at.y) / 2 + 0.02, leg.at.z * 0.5 + 0.04);
      if (seated) to.set(s * 0.12, hipY, 0.34);
      leg.bend.lerp(to, ease);
      from.set(s * 0.1, hipY, 0);
      leg.hip.position.copy(from);
      reach(leg.thigh, from, leg.bend, 0.086);
      leg.knee.position.copy(leg.bend);
      to.copy(leg.at); to.y += 0.03; to.z -= 0.02;
      reach(leg.shin, leg.bend, to, 0.074);
      leg.shoe.position.set(leg.at.x, leg.at.y, leg.at.z + 0.03);
      leg.shoe.rotation.x = name === 'walk' ? -Math.max(0, s * Math.cos(this.phase)) * 0.3 : 0;
    }

    const blink = !still && (me % 3.7 < 0.13 || (name === 'nap'));
    this.eyes.scale.y += ((blink ? 0.08 : 1) - this.eyes.scale.y) * (still ? 1 : Math.min(1, dt * 30));
    const down = { typing: 0.1, reading: 0.26, use: -0.14, hand: -0.06, thinking: -0.16, nap: 0.3 }[name] ?? 0;
    this.head.rotation.x += (down + (name === 'nap' ? wave(1.1, 0.03) : 0) - this.head.rotation.x) * ease;
    this.head.rotation.y += ((name === 'walk' || name === 'typing' ? 0 : wave(0.37, 0.22)) - this.head.rotation.y) * ease;
    this.head.rotation.z = wave(0.8, 0.02) + (name === 'thinking' ? 0.1 : 0);
    this.shade.position.z = this.sit * 0.12;
  }
}

function softShadow() {
  if (typeof document === 'undefined') return new THREE.MeshBasicMaterial({ color: '#28120a', transparent: true, opacity: 0.3, depthWrite: false });   // Node has no canvas: tests only need the shape
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d'), fade = g.createRadialGradient(32, 32, 3, 32, 32, 32);
  fade.addColorStop(0, 'rgba(40,18,10,.55)'); fade.addColorStop(0.5, 'rgba(40,18,10,.28)'); fade.addColorStop(1, 'rgba(40,18,10,0)');
  g.fillStyle = fade; g.fillRect(0, 0, 64, 64);
  return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false });
}

// The light that falls on people. The rooms have theirs painted on already.
export function peopleLights(scene) {
  scene.add(new THREE.HemisphereLight('#ffe2c2', '#7a4632', 1.65));
  const key = new THREE.DirectionalLight('#ffd9ac', 2.75);
  key.position.set(-3, 8, 7);
  const rim = new THREE.DirectionalLight('#ff9a5a', 1.5);
  rim.position.set(5, 4, -5);
  scene.add(key, rim);
}

/* ---------- faces for the card and the form ---------- */

let studio = null, broken = null;

// Throws the little studio away: the next face makes a new one (after its graphics context was lost, or on request).
export function closeStudio() {
  if (!studio) return;
  studio.renderer.dispose();
  studio = null;
}

// Draws head and shoulders into a 2D canvas.
export function portrait(canvas, style) {
  if (broken) throw broken;
  if (!studio) {
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch (error) { broken = error; throw error; }   // no WebGL at all: fail once, not at every face
    renderer.domElement.addEventListener('webglcontextlost', () => { if (studio?.renderer === renderer) studio = null; });   // the faces already drawn are plain pictures: only new ones need a new studio
    renderer.setSize(192, 192, false);
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.35;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(24, 1, 0.1, 10);
    peopleLights(scene);
    camera.position.set(0.35, 1.28, 3.1);
    camera.lookAt(0, 1.08, 0);
    studio = { renderer, scene, camera };
  }
  const person = new Person(style), { renderer, scene, camera } = studio, ctx = canvas.getContext('2d');
  if (renderer.getContext().isContextLost()) { closeStudio(); throw new Error('The graphics context is lost'); }
  person.shade.visible = false;
  person.pose('stand', { t: 0, dt: 1, still: true });
  scene.add(person);
  renderer.render(scene, camera);
  scene.remove(person);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(renderer.domElement, 0, 0, canvas.width, canvas.height);
}
