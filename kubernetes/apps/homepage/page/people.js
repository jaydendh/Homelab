// Original people, built from the look settings: a big round head on a small body, like the villagers of
// a cosy life game. Each limb is one merged mesh with vertex colours.
import * as T from "../vendor/three.js";
import { mergeGeometries } from "../vendor/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "../vendor/RoundedBoxGeometry.js";
import { advance, TOKENS } from "./blood.js";
const C = new T.Color(),
  m4 = new T.Matrix4(),
  Q = new T.Quaternion(),
  E = new T.Euler();
export const paintGeo = (g, c) => {
  C.set(c);
  if (g.index) g = g.toNonIndexed();
  const n = g.attributes.position.count,
    a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([C.r, C.g, C.b], i * 3);
  g.setAttribute("color", new T.BufferAttribute(a, 3));
  return g;
};
export const place = (g, p, r, s) => {
  p = p || [0, 0, 0];
  r = r || [0, 0, 0];
  s = s || [1, 1, 1];
  return g.applyMatrix4(m4.compose(new T.Vector3(...p), Q.setFromEuler(E.set(...r)), new T.Vector3(...s)));
};
const dark = (h, k = 0.7) =>
  "#" +
  C.set(h)
    .multiplyScalar(k * k)
    .getHexString();
const ball = (r, a = 20, b = 14) => new T.SphereGeometry(r, a, b),
  tube = (a, b, h, n = 16) => new T.CylinderGeometry(a, b, h, n, 1),
  box = (w, h, d, r = 0.01) => new RoundedBoxGeometry(w, h, d, 2, r),
  ring = (r, t, arc = Math.PI * 2) => new T.TorusGeometry(r, t, 8, 28, arc);
const cloth = new T.MeshPhysicalMaterial({
  vertexColors: true,
  roughness: 0.78,
  sheen: 0.22,
  sheenRoughness: 0.5,
  sheenColor: new T.Color("#c9b8a4"),
  side: T.DoubleSide,
  envMapIntensity: 0.7,
});
const skinM = new T.MeshPhysicalMaterial({
  vertexColors: true,
  roughness: 0.52,
  sheen: 0.06,
  sheenRoughness: 0.4,
  sheenColor: new T.Color("#ffb59a"),
  side: T.DoubleSide,
  envMapIntensity: 0.8,
});
const mesh = (list, mat) => {
  const o = new T.Mesh(
    mergeGeometries(
      list.map(([g, c, p, r, s]) => {
        place(g, p, r, s);
        return paintGeo(g, c);
      }),
    ),
    mat,
  );
  o.castShadow = true;
  o.receiveShadow = true;
  return o;
};
const lathe = (pts, a = 0, l = Math.PI * 2) => new T.LatheGeometry(new T.SplineCurve(pts.map((p) => new T.Vector2(...p))).getPoints(26), 30, a, l);
// Sizes of the small body: the head's scale, the torso's, and the lengths of arms and legs in metres
const BIG = 1.95,
  TORSO = [1.1, 0.74, 1.16],
  UPPER = 0.18,
  LOWER = 0.15,
  THIGH = 0.25,
  SHIN = 0.2;
const blush = (skin) => "#" + C.set(skin).lerp(new T.Color("#ff6f6a"), 0.42).getHexString();
const HEAD = [1.07, 1.02, 1],
  R = 0.128;
const headMeshes = (l) => {
  const s = l.skin,
    h = l.hair,
    d = [],
    covered = l.hat == "Cap" || l.hat == "Beanie";
  d.push(
    [ball(R, 30, 22), s, [0, 0, 0], , HEAD],
    [ball(R * 0.86), s, [0, -0.034, 0.012], , [1.06, 0.86, 0.96]],
    [tube(0.04, 0.045, 0.06), s, [0, -0.13, -0.008]],
  );
  for (const k of [-1, 1]) d.push([ball(0.03), s, [k * 0.136, -0.02, -0.004], , [0.5, 0.85, 0.75]]);
  d.push(
    [new T.ConeGeometry(0.013, 0.02, 3), dark(s, 0.86), [0, -0.018, 0.131], [0.35, 0, 0], [1, 1, 0.8]],
    [ring(0.022, 0.0036, 1.9), dark(s, 0.55), [0, -0.036, 0.119], [-0.2, 0, Math.PI + (Math.PI - 1.9) / 2], [1, 0.85, 1]],
  );
  for (const k of [-1, 1]) d.push([ball(0.019, 14, 10), blush(s), [k * 0.083, -0.034, 0.0975], [0, k * 0.72, 0], [1.1, 0.72, 0.3]]);
  for (const k of [-1, 1])
    d.push([box(0.034, 0.007, 0.01, 0.003), l.cut == "Bald" ? dark(s, 0.6) : dark(h, 0.85), [k * 0.05, 0.053, 0.114], [0, k * 0.4, -k * 0.08]]);
  if (l.cut != "Bald") {
    d.push([new T.SphereGeometry(R * 1.09, 30, 18, 0, Math.PI * 2, 0, 1.62), h, [0, 0.008, -0.008], [-0.42, 0, 0], HEAD]);
    if (!covered)
      d.push([ball(0.07), h, [0.035, 0.112, 0.06], [0, 0, -0.3], [1.25, 0.5, 0.8]], [ball(0.06), h, [-0.05, 0.112, 0.056], [0, 0, 0.3], [1.1, 0.5, 0.8]]);
    if (l.cut == "Long")
      d.push(
        [ball(0.13, 24, 18), h, [0, -0.08, -0.062], , [1.16, 1.15, 0.7]],
        [ball(0.05), h, [0.126, -0.055, 0.0], , [0.6, 1.9, 1]],
        [ball(0.05), h, [-0.126, -0.055, 0.0], , [0.6, 1.9, 1]],
      );
    if (l.cut == "Bun") d.push([ball(0.062), h, [0, covered ? 0.02 : 0.12, -0.132], , [1, 0.95, 1]]);
    if (l.cut == "Curly")
      for (let i = 0; i < 44; i++) {
        const y = 1 - (i / 43) * 1.25,
          r = Math.sqrt(Math.max(0, 1 - y * y)),
          a = i * 2.4,
          x = Math.cos(a) * r,
          z = Math.sin(a) * r;
        if ((z > 0.55 && y < 0.55) || (covered && y > 0.15)) continue;
        d.push([ball(0.036, 9, 7), i % 3 ? h : dark(h, 0.9), [x * 0.142, y * 0.138 + 0.006, z * 0.13 - 0.01]]);
      }
  }
  if (l.face == "Beard")
    d.push(
      [new T.SphereGeometry(R * 1.07, 26, 12, Math.PI / 2 - 1.3, 2.6, 2.02, 0.9), h, [0, -0.006, 0.006], , [1.07, 1.04, 1.02]],
      [box(0.044, 0.009, 0.012, 0.004), h, [0, -0.031, 0.125]],
    );
  if (l.face == "Freckles")
    for (const k of [-1, 1])
      for (let i = 0; i < 4; i++)
        d.push([ball(0.0036, 6, 5), "#a85f3c", [k * (0.04 + (i % 2) * 0.018 + i * 0.003), -0.022 - (i >> 1) * 0.013, 0.121 - (i % 2) * 0.009]]);
  if (l.face == "Glasses") {
    for (const k of [-1, 1])
      d.push(
        [ring(0.038, 0.0046), "#4a3328", [k * 0.05, 0.004, 0.13], [0, k * 0.26, 0]],
        [box(0.004, 0.005, 0.13, 0.002), "#17171c", [k * 0.118, 0.014, 0.06]],
      );
    d.push([box(0.026, 0.005, 0.005, 0.002), "#17171c", [0, 0.014, 0.137]]);
  }
  const c = l.hatc;
  if (l.hat == "Cap")
    d.push(
      [new T.SphereGeometry(R * 1.17, 30, 14, 0, Math.PI * 2, 0, 1.5), c, [0, 0.022, -0.006], [-0.16, 0, 0], [1.06, 0.98, 1.03]],
      [tube(0.1, 0.104, 0.011, 28), dark(c, 0.85), [0, 0.042, 0.118], [0.16, 0, 0], [1, 1, 1.05]],
      [ball(0.012), dark(c), [0, 0.166, -0.02]],
    );
  if (l.hat == "Beanie")
    d.push(
      [new T.SphereGeometry(R * 1.18, 30, 14, 0, Math.PI * 2, 0, 1.55), c, [0, 0.022, -0.01], [-0.3, 0, 0], [1.06, 1.08, 1.03]],
      [ring(0.139, 0.02), dark(c, 0.88), [0, 0.04, -0.008], [Math.PI / 2 - 0.3, 0, 0], [1.06, 1.02, 1]],
      [ball(0.034), "#efe9dd", [0, 0.19, -0.06]],
    );
  if (l.hat == "Headphones")
    d.push(
      [ring(0.158, 0.011, Math.PI), c, [0, 0.006, -0.008], , [1, 1.02, 1]],
      [tube(0.043, 0.043, 0.034, 22), c, [0.15, -0.008, -0.004], [0, 0, Math.PI / 2]],
      [tube(0.043, 0.043, 0.034, 22), c, [-0.15, -0.008, -0.004], [0, 0, Math.PI / 2]],
    );
  if (l.hat == "Bow")
    for (const k of [-1, 1]) d.push([new T.ConeGeometry(0.036, 0.07, 14), c, [0.07 + k * 0.034, 0.135, 0.03], [0, 0, (k * Math.PI) / 2], [1, 1, 0.6]]);
  if (l.hat == "Bow") d.push([ball(0.015), dark(c), [0.07, 0.135, 0.03]]);
  const eyes = mesh(
    [-1, 1].flatMap((k) => [
      [ball(0.0195, 16, 12), "#33211c", [k * 0.05, 0, 0], [0, k * 0.36, 0], [0.84, 1.45, 0.4]],
      [ball(0.0068, 8, 6), "#ffffff", [k * 0.05 + 0.005, 0.0125, 0.0066], , [1, 1.1, 0.5]],
      [ball(0.0036, 6, 5), "#e8d3c6", [k * 0.05 - 0.005, -0.014, 0.0068], , [1, 1, 0.5]],
    ]),
    skinM,
  );
  eyes.position.set(0, 0.008, 0.1155);
  return [mesh(d, skinM), eyes];
};
const torso = (l) => {
  const w = { Slim: 0.9, Regular: 1, Broad: 1.15 }[l.size] || 1,
    c = l.coat,
    D = 0.7,
    d = [],
    base = [
      [0.001, -0.1],
      [0.135, -0.095],
      [0.148, -0.02],
      [0.136, 0.12],
      [0.152, 0.28],
      [0.168, 0.39],
      [0.158, 0.455],
      [0.105, 0.51],
      [0.06, 0.535],
      [0.05, 0.56],
    ],
    out = base.map(([r, y]) => [r + 0.013, y]),
    front = (y) => {
      const p = base;
      for (let i = 1; i < p.length; i++)
        if (y <= p[i][1]) {
          const t = (y - p[i - 1][1]) / (p[i][1] - p[i - 1][1]);
          return (p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t) * D;
        }
      return 0.05;
    };
  const inner = l.top == "Blazer" ? "#f1ede4" : c;
  d.push([lathe(base), inner, , , [w, 1, D]], [ball(0.14, 22, 12), l.legs, [0, -0.055, 0], , [w * 1.02, 0.55, D * 1.04]]);
  if (l.top == "Sweater")
    d.push(
      [ring(0.062, 0.013), dark(c, 0.86), [0, 0.527, 0.0], [Math.PI / 2 + 0.12, 0, 0], [1, 0.86, 1]],
      [ring(0.15 * w, 0.012), dark(c, 0.86), [0, -0.045, 0], [Math.PI / 2, 0, 0], [1, D, 1]],
    );
  if (l.top == "Shirt and tie" || l.top == "Blazer") {
    const shirt = l.top == "Blazer" ? "#f7f4ec" : c;
    for (const k of [-1, 1]) d.push([box(0.062, 0.034, 0.012, 0.005), shirt, [k * 0.034, 0.515, 0.056], [0.5, k * 0.35, -k * 0.5]]);
    if (l.top != "Blazer") {
      d.push([box(0.03, 0.026, 0.02, 0.006), l.hatc, [0, 0.496, 0.075], [0.35, 0, 0]]);
      for (let i = 0; i < 7; i++) {
        const y = 0.47 - i * 0.046;
        d.push([box(0.026 + i * 0.0035, 0.05, 0.01, 0.003), l.hatc, [0, y, front(y) + 0.008], [y > 0.4 ? -0.5 : 0.06, 0, 0]]);
      }
      for (let i = 0; i < 4; i++) d.push([ball(0.004, 6, 5), "#fff", [0.03, 0.4 - i * 0.09, front(0.4 - i * 0.09) + 0.002]]);
    }
  }
  if (l.top == "Blazer") {
    d.push([lathe([[0.142, -0.15], ...out.slice(1, -1), [0.062, 0.545]], 0.36, Math.PI * 2 - 0.72), c, , , [w, 1, D]]);
    for (const k of [-1, 1]) d.push([box(0.05, 0.2, 0.012, 0.004), dark(c, 0.84), [k * 0.062 * w, 0.4, front(0.38) + 0.012], [-0.1, k * 0.42, k * 0.24]]);
    for (const y of [0.12, 0.04]) d.push([ball(0.007, 8, 6), dark(c, 0.5), [0.062, y, front(y) + 0.014]]);
    d.push([box(0.036, 0.014, 0.006, 0.002), l.hatc, [-0.09 * w, 0.36, front(0.36) - 0.004], [0, -0.5, 0]]);
  }
  if (l.top == "Hoodie") {
    d.push(
      [ball(0.1, 22, 14), dark(c, 0.9), [0, 0.485, -0.082], [0.4, 0, 0], [1.12, 0.72, 0.62]],
      [ring(0.076, 0.02), dark(c, 0.9), [0, 0.51, 0.0], [Math.PI / 2 + 0.25, 0, 0], [1.05, 0.95, 1]],
      [box(0.19 * w, 0.1, 0.03, 0.014), dark(c, 0.9), [0, 0.07, front(0.07)]],
      [ring(0.148 * w, 0.016), dark(c, 0.86), [0, -0.06, 0], [Math.PI / 2, 0, 0], [1, D, 1]],
    );
    for (const k of [-1, 1]) d.push([tube(0.0035, 0.0035, 0.12, 6), "#f1ede4", [k * 0.032, 0.42, front(0.42) + 0.008], [0.06, 0, 0]]);
  }
  if (l.tool == "Backpack") {
    d.push([box(0.24, 0.33, 0.13, 0.045), l.hatc, [0, 0.29, -0.185]], [box(0.19, 0.13, 0.05, 0.02), dark(l.hatc, 0.86), [0, 0.21, -0.262]]);
    for (const k of [-1, 1]) d.push([ring(0.1, 0.013), dark(l.hatc, 0.7), [k * 0.095 * w, 0.38, -0.01], [0, Math.PI / 2, 0], [1.05, 1.25, 1]]);
  }
  return mesh(d, cloth);
};
const held = {
  Mug: () => [
    [tube(0.036, 0.032, 0.082), "#f3eee4", [0, -0.3, 0.05], [Math.PI / 2, 0, 0]],
    [ring(0.022, 0.006), "#f3eee4", [0.044, -0.3, 0.05], [Math.PI / 2, 0, 0]],
  ],
  Folder: () => [[box(0.2, 0.27, 0.018, 0.004), "#d9a441", [-0.02, -0.25, 0.045], [0.1, 0, 0]]],
  Tablet: () => [
    [box(0.19, 0.25, 0.012, 0.005), "#1d2027", [-0.02, -0.25, 0.05], [0.1, 0, 0]],
    [box(0.17, 0.22, 0.002, 0.001), "#9cd3ff", [-0.02, -0.25, 0.058], [0.1, 0, 0]],
  ],
  Paper: () => [[box(0.2, 0.28, 0.006, 0.002), "#fbfaf6", [-0.02, -0.25, 0.05], [0.1, 0, 0]]],
};
const KEYS = ["y", "lean", "head", "turn", "lL", "lR", "kL", "kR", "aL", "aR", "oL", "oR", "eL", "eR"];
const STAND = 0.03 + THIGH + SHIN + 0.055;
const POSE = {
  stand: { y: STAND, aL: 0.02, aR: 0.02, oL: 0.1, oR: 0.1, eL: -0.15, eR: -0.15 },
  walk: { y: STAND, lean: 0.05, oL: 0.08, oR: 0.08, eL: -0.4, eR: -0.4 },
  type: { y: 0.52, lean: 0.1, head: 0.1, lL: -1.45, lR: -1.45, kL: 1.2, kR: 1.2, aL: -1, aR: -1, oL: 0.02, oR: 0.02, eL: -0.58, eR: -0.58 },
  talk: { y: 0.52, lean: 0.04, lL: -1.5, lR: -1.5, kL: 1.5, kR: 1.5, aL: -0.5, aR: -0.5, oL: 0.1, oR: 0.1, eL: -1.05, eR: -1.05 },
  sofa: { y: 0.47, lean: -0.24, head: 0.14, lL: -1.42, lR: -1.42, kL: 1.3, kR: 1.3, aL: -0.2, aR: -0.35, oL: 0.5, oR: 0.16, eL: -0.5, eR: -0.95 },
  wait: { y: 0.52, lean: 0, head: -0.08, lL: -1.5, lR: -1.5, kL: 1.5, kR: 1.5, aL: -0.5, aR: -2.85, oL: 0.06, oR: 0.12, eL: -1.1, eR: -0.18 },
  reach: { y: STAND, lean: 0.12, head: 0.22, aL: -0.7, aR: -0.95, oL: 0.05, oR: 0.05, eL: -0.75, eR: -0.6 },
  sip: { y: STAND, lean: -0.02, head: -0.02, aL: 0.02, aR: -0.45, oL: 0.1, oR: 0.1, eL: -0.2, eR: -1.7 },
  punch: { y: STAND - 0.03, lean: 0.14, aL: -1.15, aR: -1.15, oL: 0.05, oR: 0.05, eL: -1.5, eR: -1.5, lL: -0.25, lR: 0.3, kL: 0.25, kR: 0.15 },
  cheer: { y: STAND, lean: -0.06, head: -0.1, aL: -2.7, aR: -2.7, oL: 0.3, oR: 0.3, eL: -0.3, eR: -0.3 },
  carry: { y: STAND, lean: 0.03, aL: -0.35, aR: -0.35, oL: 0.08, oR: 0.08, eL: -1.2, eR: -0.4 },
};
export class Person {
  constructor(look) {
    this.root = new T.Group();
    this.pose = Object.fromEntries(KEYS.map((k) => [k, { x: POSE.stand[k] || 0, v: 0 }]));
    this.phase = 0;
    this.amt = { x: 0, v: 0 };
    this.seed = Math.random() * 20;
    this.build(look);
  }
  build(l) {
    const r = this.root;
    r.traverse((o) => o.geometry?.dispose());
    r.clear();
    const G = (p, x, y, z) => {
        const g = new T.Group();
        g.position.set(x, y, z);
        p.add(g);
        return g;
      },
      w = { Slim: 0.9, Regular: 1, Broad: 1.15 }[l.size] || 1;
    this.hips = G(r, 0, STAND, 0);
    this.spine = G(this.hips, 0, 0.02, 0);
    const body = torso(l);
    body.scale.set(...TORSO);
    this.spine.add(body);
    this.head = G(this.spine, 0, 0.63, 0.012);
    this.head.scale.setScalar(BIG);
    const [h, e] = headMeshes(l);
    this.head.add(h, e);
    this.eyes = e;
    const arm = (k) => {
      const s = G(this.spine, k * (0.168 * w + 0.02), 0.325, 0),
        f = G(s, 0, -UPPER, 0);
      s.add(
        mesh(
          [
            [ball(0.06), l.coat, [0, 0, 0]],
            [tube(0.06, 0.055, UPPER), l.coat, [0, -UPPER / 2, 0]],
            [ball(0.055), l.coat, [0, -UPPER, 0]],
          ],
          cloth,
        ),
      );
      f.add(
        mesh(
          [
            [tube(0.055, 0.058, LOWER - 0.04), l.coat, [0, -(LOWER - 0.04) / 2, 0]],
            [tube(0.061, 0.061, 0.026), l.top == "Blazer" ? "#f1ede4" : dark(l.coat, 0.86), [0, -LOWER + 0.04, 0]],
            [ball(0.055), l.skin, [0, -LOWER, 0.004], , [0.9, 1.05, 1]],
          ],
          cloth,
        ),
      );
      return [s, f];
    };
    [this.aL, this.eL] = arm(1);
    [this.aR, this.eR] = arm(-1);
    const leg = (k) => {
      const s = G(this.hips, k * 0.08 * w, -0.03, 0),
        n = G(s, 0, -THIGH, 0);
      s.add(
        mesh(
          [
            [tube(0.086 * Math.sqrt(w), 0.072, THIGH), l.legs, [0, -THIGH / 2, 0]],
            [ball(0.072), l.legs, [0, -THIGH, 0]],
          ],
          cloth,
        ),
      );
      n.add(
        mesh(
          [
            [tube(0.071, 0.066, SHIN), l.legs, [0, -SHIN / 2, 0]],
            [ball(0.09), dark(l.legs, 0.55), [0, -SHIN + 0.005, 0.03], , [0.9, 0.72, 1.3]],
            [box(0.15, 0.022, 0.22, 0.01), "#fff3dc", [0, -SHIN - 0.043, 0.03]],
          ],
          cloth,
        ),
      );
      return [s, n];
    };
    [this.lL, this.kL] = leg(1);
    [this.lR, this.kR] = leg(-1);
    this.items = {};
    for (const k in held) {
      const m = mesh(held[k](), cloth);
      m.visible = false;
      m.position.y = 0.245 - LOWER; // these were made for a longer arm
      this.items[k] = m;
      (k == "Mug" ? this.eR : this.eL).add(m);
    }
    this.tool = l.tool;
  }
  show(item) {
    for (const k in this.items) this.items[k].visible = k == item;
  }
  // kind: a POSE name; speed in metres a second; t in seconds
  update(kind, speed, dt, t, talking, snap) {
    const P = this.pose,
      to = POSE[kind] || POSE.stand,
      moving = speed > 0.12,
      v = (k) => P[k].x;
    for (const k of KEYS) {
      let g = to[k] || 0;
      if (snap) {
        P[k].x = g;
        P[k].v = 0;
      } else advance(P[k], g, dt, k == "y" ? TOKENS.drift : [0.55, 0.08]);
    }
    advance(this.amt, moving ? Math.min(1, speed / 1.1) : 0, dt, TOKENS.reflow);
    const w = snap ? 0 : this.amt.x;
    this.phase += (speed * dt * Math.PI) / 0.5; // short legs, quick steps
    const s = Math.sin(this.phase),
      c = Math.cos(this.phase),
      q = t + this.seed,
      br = Math.sin(q * 1.7) * 0.008;
    this.hips.position.y = v("y") + w * (Math.abs(c) * 0.04 - 0.02);
    this.hips.rotation.y = w * s * 0.1;
    this.hips.rotation.z = w * c * 0.07;
    this.spine.rotation.set(v("lean") + br, -w * s * 0.18 + (talking ? Math.sin(q * 2.1) * 0.05 : 0), 0);
    this.spine.scale.set(1, 1 + br * 0.5, 1 + br);
    this.head.rotation.set(
      v("head") - v("lean") * 0.6 + (talking ? Math.sin(q * 5) * 0.045 : Math.sin(q * 0.6) * 0.03),
      w * s * 0.1 + (moving ? 0 : Math.sin(q * 0.37) * Math.sin(q * 0.23) * 0.35),
      talking ? Math.sin(q * 2.6) * 0.05 : 0,
    );
    this.lL.rotation.x = v("lL") - w * s * 0.52;
    this.lR.rotation.x = v("lR") + w * s * 0.52;
    this.kL.rotation.x = v("kL") + w * (0.12 + 0.85 * Math.max(0, c));
    this.kR.rotation.x = v("kR") + w * (0.12 + 0.85 * Math.max(0, -c));
    const jab = (k) => (kind == "punch" && !snap && !moving ? Math.max(0, Math.sin(q * 6 + k)) ** 3 : 0),
      hop = kind == "cheer" && !snap && !moving ? Math.abs(Math.sin(q * 5)) : 0;
    this.hips.position.y += hop * 0.09 + (kind == "punch" && !snap ? Math.abs(Math.sin(q * 6)) * 0.02 : 0);
    const ty = kind == "type" && !snap ? 1 : 0,
      ta = talking ? 1 : 0;
    this.aL.rotation.set(v("aL") - jab(0) * 0.5 + w * s * 0.42 + ty * Math.sin(q * 9) * 0.018 - ta * (0.25 + Math.sin(q * 3.1) * 0.22), 0, v("oL") + ta * 0.1);
    this.aR.rotation.set(
      v("aR") -
        jab(Math.PI) * 0.5 -
        w * s * 0.42 * (kind == "carry" ? 0.4 : 1) +
        ty * Math.sin(q * 9 + 2) * 0.018 -
        ta * (0.15 + Math.sin(q * 2.3 + 1) * 0.2) +
        (kind == "wait" ? Math.sin(q * 3) * 0.05 : 0),
      0,
      -v("oR") - (kind == "wait" ? Math.sin(q * 3) * 0.1 : 0),
    );
    this.eL.rotation.x = v("eL") + jab(0) * 1.4 + ty * Math.sin(q * 13) * 0.05;
    this.eR.rotation.x = v("eR") + jab(Math.PI) * 1.4 + ty * Math.sin(q * 11 + 1) * 0.05;
    const b = (q * 0.31) % 1;
    this.eyes.scale.y = b < 0.03 && !snap ? 0.12 : 1;
  }
}
