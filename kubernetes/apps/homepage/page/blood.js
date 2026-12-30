// Ported from Blood (github.com/anomalyco/blood): pkg/noise, pkg/materials and pkg/motion.
// MIT License, Copyright (c) 2026 Anomaly. Full text in LICENSES.txt.
const HX = 0x9e3779b1,
  HY = 0x85ebca77,
  S2 = Math.SQRT1_2,
  TAU = Math.PI * 2;
const mix = (h) => {
  const s = (Math.imul(h, 747796405) + 2891336453) >>> 0,
    m = Math.imul((s >>> ((s >>> 28) + 4)) ^ s, 277803737) >>> 0;
  return ((m >>> 22) ^ m) >>> 0;
};
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x),
  lerp = (a, b, t) => a + (b - a) * t,
  sm = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10),
  wrap = (v, p) => ((v % p) + p) % p;
const gx = [1, -1, 0, 0, S2, -S2, S2, -S2],
  gy = [0, 0, 1, -1, S2, S2, -S2, -S2];
const lattice = (x, y, px, py, seed, f) => {
  const i = Math.floor(x),
    j = Math.floor(y),
    fx = x - i,
    fy = y - j,
    x0 = wrap(i, px),
    x1 = x0 + 1 == px ? 0 : x0 + 1,
    y0 = wrap(j, py),
    y1 = y0 + 1 == py ? 0 : y0 + 1,
    u = fade(fx),
    v = fade(fy),
    a = Math.imul(x0, HX),
    b = Math.imul(x1, HX),
    c = Math.imul(y0, HY),
    d = Math.imul(y1, HY);
  return lerp(
    lerp(f(mix(seed ^ (a + c)), fx, fy), f(mix(seed ^ (b + c)), fx - 1, fy), u),
    lerp(f(mix(seed ^ (a + d)), fx, fy - 1), f(mix(seed ^ (b + d)), fx - 1, fy - 1), u),
    v,
  );
};
const val = (h) => (h >>> 8) / 8388608 - 1,
  grad = (h, x, y) => gx[h & 7] * x + gy[h & 7] * y;
export const value2 = (x, y, px, py, s) => lattice(x, y, px, py, s, val);
export const perlin2 = (x, y, px, py, s) => clamp(lattice(x, y, px, py, s, grad) * 1.4, -1, 1);
export const fbm2 = (x, y, px, py, o, g, s) => {
  let a = 1,
    t = 0,
    n = 0;
  for (let k = 0; k < o; k++) {
    t += a * perlin2(x, y, px, py, s);
    n += a;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
    a *= g;
    s = (s + 0x9e3779b9) | 0;
  }
  return t / n;
};
const jit = (h) => ((h & 65535) + 0.5) / 65536;
const worley = (x, y, px, py, j, seed) => {
  const ci = Math.floor(x),
    cj = Math.floor(y);
  let d1 = 99,
    d2 = 99,
    id = 0;
  for (let b = -1; b < 2; b++)
    for (let a = -1; a < 2; a++) {
      const h0 = Math.imul(wrap(ci + a, px), HX) + Math.imul(wrap(cj + b, py), HY),
        h = mix(seed ^ h0),
        dx = a + 0.5 + (jit(h) - 0.5) * j - (x - ci),
        dy = b + 0.5 + (jit(h >>> 16) - 0.5) * j - (y - cj),
        r = dx * dx + dy * dy;
      if (r < d1) {
        d2 = d1;
        d1 = r;
        id = h0;
      } else if (r < d2) d2 = r;
    }
  return { f1: Math.sqrt(d1), edge: Math.sqrt(d2) - Math.sqrt(d1), id: mix(seed ^ 0x517cc1b7 ^ id) };
};
const cell01 = (id, ch) => (mix(id ^ (Math.imul(ch, HX) + Math.imul(0x27d4eb2f, HY))) >>> 8) / 16777216;
const L3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
  X = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const { sin, cos, abs, asin, PI } = Math;
// Every recipe takes u, v in one seamless tile and returns [linear colour, height 0..1, roughness].
export const RECIPES = {
  oak_quartersawn(u, v, s) {
    const warp = fbm2(u * 3, v * 2, 3, 2, 4, 0.52, s ^ 0x3101),
      fw = perlin2(u * 14, v * 4, 14, 4, s ^ 0x310b),
      late = sm(0.52, 0.88, sin(TAU * (18 * u + 1.15 * warp + 0.14 * fw)) * 0.5 + 0.5),
      fleck = sm(0.42, 0.72, perlin2(u * 5, v * 26, 5, 26, s ^ 0x3115)),
      pore = sm(0.68, 0.88, value2(u * 72, v * 12, 72, 12, s ^ 0x311f)) * (0.45 + 0.55 * late),
      tone = fbm2(u * 2, v * 2, 2, 2, 2, 0.5, s ^ 0x3129);
    return [
      X(L3(L3([0.21, 0.128, 0.066], [0.105, 0.06, 0.028], late), [0.25, 0.158, 0.082], fleck * 0.45), (0.92 + 0.12 * tone) * (1 - 0.35 * pore)),
      0.72 - 0.18 * late - 0.52 * pore + 0.08 * fleck,
      0.46 + 0.1 * pore - 0.06 * fleck + 0.04 * late,
    ];
  },
  walnut_dark(u, v, s) {
    const arch = cos(TAU * 2 * u) * 0.5 + 0.5,
      swell = cos(TAU * v) * 0.5 + 0.5,
      warp = fbm2(u * 3, v * 2, 3, 2, 4, 0.55, s ^ 0x3201),
      streak = sm(0.38, 0.84, sin(TAU * (10 * arch + 2.8 * swell * arch + 2.4 * warp)) * 0.5 + 0.5),
      pore = sm(0.7, 0.9, value2(u * 68, v * 14, 68, 14, s ^ 0x320d)),
      w = fbm2(u * 2, v, 2, 1, 2, 0.5, s ^ 0x3217);
    return [
      X(L3([0.112, 0.062, 0.032], [0.034, 0.018, 0.01], streak), (0.9 + 0.16 * w) * (1 - 0.32 * pore)),
      0.74 - 0.16 * streak - 0.5 * pore,
      0.44 + 0.1 * pore + 0.04 * streak - 0.03 * w,
    ];
  },
  plaster_lime(u, v, s) {
    const wx = fbm2(u * 3, v * 3, 3, 3, 3, 0.5, s ^ 0x3501) * 0.18,
      wy = fbm2(u * 3, v * 3, 3, 3, 3, 0.5, s ^ 0x350b) * 0.18,
      arc = 1 - abs(perlin2(u * 5 + wx, v * 5 + wy, 5, 5, s ^ 0x3515)),
      cloud = fbm2(u * 4, v * 4, 4, 4, 4, 0.52, s ^ 0x351f),
      grit = value2(u * 56, v * 56, 56, 56, s ^ 0x3529);
    return [
      L3([0.47, 0.43, 0.36], [0.64, 0.6, 0.53], clamp(0.5 + 0.28 * cloud + 0.16 * (arc - 0.5) + 0.06 * grit, 0, 1)),
      0.45 * arc + 0.35 * (cloud * 0.5 + 0.5) + 0.2 * (grit * 0.5 + 0.5),
      0.82 + 0.05 * (1 - arc) + 0.03 * grit,
    ];
  },
  terrazzo_waxed(u, v, s) {
    const W = (n, j, a, seed) => {
        const w = worley(u * n, v * n, n, n, j, seed),
          r = a + 0.18 * cell01(w.id, 2);
        return [cell01(w.id, 1) < 0.6 ? (1 - sm(r - 0.04, r + 0.02, w.f1)) * sm(0.02, 0.09, w.edge) : 0, w.id];
      },
      chip = (id) => {
        const p = cell01(id, 3);
        return X(
          p < 0.28 ? [0.6, 0.54, 0.45] : p < 0.5 ? [0.32, 0.155, 0.088] : p < 0.7 ? [0.034, 0.032, 0.032] : p < 0.86 ? [0.34, 0.36, 0.32] : [0.48, 0.35, 0.18],
          0.88 + 0.22 * cell01(id, 4),
        );
      },
      c = W(24, 0.92, 0.26, s ^ 0x3411),
      f = W(48, 0.95, 0.24, s ^ 0x341b),
      m = fbm2(u * 8, v * 8, 8, 8, 3, 0.55, s ^ 0x3425),
      k = c[0] + f[0] * (1 - c[0]);
    return [L3(L3(X([0.14, 0.11, 0.085], 0.9 + 0.14 * m), chip(f[1]), f[0]), chip(c[1]), c[0]), 0.45 + 0.38 * k, lerp(0.36, 0.2, k) + 0.03 * m];
  },
  wool_kilim(u, v, s) {
    const vp = wrap(v + fbm2(u * 4, v * 4, 4, 4, 3, 0.5, s ^ 0x1101) * 0.005, 1),
      band = sin(TAU * 3 * vp),
      sub = cos(TAU * 9 * vp),
      tri = (2 / PI) * asin(clamp(cos(TAU * 6 * u), -0.9999, 0.9999)),
      zig = cos(TAU * (12 * vp + 0.65 * tri));
    let b = L3([0.32, 0.056, 0.026], [0.024, 0.04, 0.08], sm(0.18, 0.26, band));
    b = L3(b, [0.35, 0.2, 0.042], sm(0.48, 0.58, sub) * (1 - sm(-0.15, 0.05, band)));
    b = L3(b, [0.38, 0.31, 0.21], sm(0.8, 0.87, abs(sub)));
    b = L3(b, [0.026, 0.021, 0.018], sm(0.72, 0.8, zig) * sm(0.28, 0.38, band));
    const slub = fbm2(u * 16, v * 4, 16, 4, 3, 0.55, s ^ 0x1109),
      crown = clamp(0.58 * (sin(TAU * 64 * v) * 0.5 + 0.5) + 0.24 * (cos(TAU * 28 * u) * 0.5 + 0.5) + 0.18 * (slub * 0.5 + 0.5), 0, 1);
    return [X(b, (0.92 + 0.12 * slub) * (0.86 + 0.18 * crown)), crown, 0.88 + 0.05 * (1 - crown)];
  },
  tweed_herringbone(u, v, s) {
    const zig = (2 / PI) * asin(clamp(cos(TAU * 6 * u), -0.9999, 0.9999)),
      tw = sin(TAU * (24 * v + 4.5 * zig)) * 0.5 + 0.5,
      slub = fbm2(u * 12, v * 12, 12, 12, 3, 0.5, s ^ 0x1201),
      fl = value2(u * 64, v * 64, 64, 64, s ^ 0x1207),
      ct = sm(-0.35, 0.35, sin(TAU * 6 * u));
    let b = L3([0.026, 0.024, 0.023], L3([0.105, 0.072, 0.044], [0.22, 0.165, 0.105], ct * 0.55), sm(0.22, 0.78, tw));
    b = L3(b, [0.19, 0.068, 0.028], sm(0.76, 0.92, fl) * 0.65);
    return [X(b, 0.88 + 0.14 * slub), 0.6 * tw + 0.3 + 0.1 * slub, 0.88];
  },
  linen_natural(u, v, s) {
    const a = fbm2(u * 6, v * 28, 6, 28, 2, 0.5, s ^ 0x1401),
      b = fbm2(u * 28, v * 6, 28, 6, 2, 0.5, s ^ 0x140b),
      w = sin(TAU * 40 * u),
      f = sin(TAU * 40 * v),
      bk = w * f * 0.5 + 0.5,
      dr = fbm2(u * 3, v * 3, 3, 3, 3, 0.5, s ^ 0x1415);
    return [
      L3([0.39, 0.34, 0.27], [0.56, 0.51, 0.43], clamp(0.5 + 0.22 * (a - b) + 0.16 * dr + 0.1 * (bk - 0.5), 0, 1)),
      clamp(0.45 * (abs(w) * (0.5 + 0.16 * a) + abs(f) * (0.5 + 0.16 * b)) + 0.35 * bk + 0.15, 0, 1),
      0.85,
    ];
  },
  leather(u, v, s) {
    const w = worley(u * 44, v * 44, 44, 44, 0.88, s ^ 0x4313),
      c = clamp(sm(0.03, 0.26, w.edge) * (0.88 + 0.24 * cell01(w.id, 2)), 0, 1),
      p = fbm2(u * 3, v * 3, 3, 3, 3, 0.52, s ^ 0x431d) * 0.5 + 0.5;
    return [X(L3([0.55, 0.55, 0.55], [1, 1, 1], c), 0.8 + 0.3 * p), c, lerp(0.62, 0.4, c)];
  },
};
// pkg/motion: a spring is a time to settle and a bounce, solved in closed form, so any frame rate looks the same.
export const TOKENS = { settle: [0.3, 0], reflow: [0.4, 0], glide: [0.28, 0], morph: [0.3, 0.16], drift: [0.85, 0], camera: [1.2, 0] };
export const advance = (m, to, dt, [dur, bounce]) => {
  const w = TAU / dur,
    z = 1 - bounce,
    a = m.x - to;
  if (z > 0.9999) {
    const b = m.v + w * a,
      e = Math.exp(-w * dt);
    m.x = to + (a + b * dt) * e;
    m.v = (b - w * (a + b * dt)) * e;
  } else {
    const g = z * w,
      d = w * Math.sqrt(1 - z * z),
      b = (m.v + g * a) / d,
      e = Math.exp(-g * dt),
      c = cos(d * dt),
      q = sin(d * dt);
    m.x = to + e * (a * c + b * q);
    m.v = e * (m.v * c - (a * d + g * b) * q);
  }
  return m.x;
};
