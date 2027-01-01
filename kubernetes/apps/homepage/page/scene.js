// The office itself: rooms, furniture, light, camera. three.js draws it; the surfaces come from Blood's material recipes.
import * as T from "../vendor/three.js";
import { mergeGeometries } from "../vendor/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "../vendor/RoundedBoxGeometry.js";
import { RoomEnvironment } from "../vendor/RoomEnvironment.js";
import { RECIPES, advance, TOKENS } from "./blood.js";
import { Person, paintGeo, place } from "./people.js";
import { makeWorld } from "./world.js";
const PI = Math.PI,
  srgb = (c) => 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const cnv = (w, h = w) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};
const rest = () => new Promise((r) => setTimeout(r));
const bake = async (name, w, h, gain = 1) => {
  const f = RECIPES[name],
    out = [0, 1, 2].map(() => {
      const c = cnv(w, h),
        x = c.getContext("2d");
      return { c, x, d: x.createImageData(w, h) };
    });
  let t = performance.now();
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const [c, b, r] = f(i / w, j / h, 7),
        k = (j * w + i) * 4;
      out[0].d.data.set([srgb(Math.min(1, c[0] * gain)), srgb(Math.min(1, c[1] * gain)), srgb(Math.min(1, c[2] * gain)), 255], k);
      const B = b * 255,
        U = r * 255;
      out[1].d.data.set([B, B, B, 255], k);
      out[2].d.data.set([U, U, U, 255], k);
    }
    if (performance.now() - t > 24) {
      await rest();
      t = performance.now();
    }
  }
  return out.map((o) => (o.x.putImageData(o.d, 0, 0), o.c));
};
const tex = (c, s) => {
  const t = new T.CanvasTexture(c);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.anisotropy = 8;
  if (s) t.colorSpace = T.SRGBColorSpace;
  return t;
};
// Boards cut from one baked sheet, laid in a staggered pattern
const boards = (sheets, nx, ny, shade) =>
  sheets.map((s, k) => {
    const S = 1024,
      c = cnv(S),
      x = c.getContext("2d"),
      w = S / nx,
      h = S / ny;
    let n = 3;
    const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < nx; i++)
      for (let j = -1; j < ny; j++) {
        const y = (j + ((i * 0.37) % 1)) * h,
          sx = rnd() * (s.width * 0.66),
          sy = rnd() * (s.height * 0.45),
          br = rnd();
        x.drawImage(s, sx, sy, s.width / 3, s.height * 0.55, i * w, y, w, h);
        x.drawImage(s, sx, sy, s.width / 3, s.height * 0.55, i * w, y + S, w, h);
        if (!k) {
          x.fillStyle = br > 0.5 ? `rgba(255,226,180,${(br - 0.5) * shade})` : `rgba(30,12,0,${(0.5 - br) * shade})`;
          x.fillRect(i * w, y, w, h);
          x.fillRect(i * w, y + S, w, h);
        }
        if (k < 2) {
          x.fillStyle = k ? "#000" : "#0009";
          for (const q of [y, y + S]) x.fillRect(i * w, q, w, 2);
          x.fillRect(i * w, y, 2, h);
          x.fillRect(i * w, y + S, 2, h);
        }
      }
    return c;
  });

export async function start({ stage, canvas, people, lift, plan, looks, onPick, onLaptop, calm, visible, say }) {
  const small = Math.min(innerWidth, screen.width) < 700,
    gl = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = T.PCFSoftShadowMap;
  gl.toneMapping = T.NeutralToneMapping; // keeps the friendly colours as they are
  gl.toneMappingExposure = 1;
  let ratio = Math.min(devicePixelRatio || 1, small ? 1.75 : 2);
  const S = new T.Scene(),
    cam = new T.PerspectiveCamera(26, 1.6, 1, 900),
    pm = new T.PMREMGenerator(gl);
  S.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  S.environmentIntensity = 0.34;
  const M = {},
    tile = (m, x, y = x) => ((m.userData.tile = [x, y]), m);
  const surf = async (n, label, rec, w, h, t, o = {}, gain = 1, cut) => {
    say(label);
    await rest();
    let b = await bake(rec, w, h, gain);
    if (cut) b = boards(b, ...cut);
    const { phys, bump = 1, ...r } = o,
      A = phys ? T.MeshPhysicalMaterial : T.MeshStandardMaterial;
    M[n] = tile(new A({ map: tex(b[0], 1), bumpMap: tex(b[1]), bumpScale: bump, roughnessMap: tex(b[2]), roughness: 1, ...r }), ...t);
  };
  await surf(
    "oak",
    "Laying the oak floor",
    "oak_quartersawn",
    384,
    384,
    [2.6, 2.6],
    { phys: 1, bump: 0.6, clearcoat: 0.2, clearcoatRoughness: 0.4 },
    2.7,
    [12, 2, 0.42],
  );
  await surf(
    "walnut",
    "Cutting the walnut desks",
    "walnut_dark",
    256,
    384,
    [0.6, 1.2],
    { phys: 1, bump: 0.3, clearcoat: 0.2, clearcoatRoughness: 0.4 },
    3.6,
  );
  await surf("plaster", "Plastering the walls", "plaster_lime", 256, 256, [2.2, 2.2], { bump: 0.5 }, 1.7);
  await surf(
    "terrazzo",
    "Polishing the hall",
    "terrazzo_waxed",
    512,
    512,
    [1.25, 1.25],
    { phys: 1, bump: 0.1, clearcoat: 0.3, clearcoatRoughness: 0.4, color: "#ffe9cf" },
    3.4,
  );
  await surf(
    "kilim",
    "Weaving the rugs",
    "wool_kilim",
    384,
    384,
    [1.1, 1.1],
    { phys: 1, bump: 2, sheen: 0.55, sheenRoughness: 0.45, sheenColor: new T.Color(0.64, 0.56, 0.44) },
    1.25,
  );
  await surf("tweed", "Weaving the rugs", "tweed_herringbone", 256, 256, [0.42, 0.42], { bump: 1.5 }, 2.1);
  await surf(
    "linen",
    "Covering the sofa",
    "linen_natural",
    256,
    256,
    [0.4, 0.4],
    { phys: 1, bump: 1.4, sheen: 0.3, sheenRoughness: 0.55, sheenColor: new T.Color(0.76, 0.71, 0.62) },
    1,
  );
  await surf(
    "leather",
    "Covering the sofa",
    "leather",
    256,
    256,
    [0.4, 0.4],
    { phys: 1, bump: 1, clearcoat: 0.22, clearcoatRoughness: 0.26, vertexColors: true },
    1,
  );
  say("Placing the furniture");
  await rest();
  const std = (o) => new T.MeshStandardMaterial(o);
  M.paint = std({ vertexColors: true, roughness: 0.55 });
  M.soft = std({ vertexColors: true, roughness: 0.9 });
  M.gloss = new T.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.06 });
  M.tile = std({ color: "#5b626c", roughness: 0.6 });
  M.steel = std({ color: new T.Color(0.64, 0.65, 0.67), metalness: 1, roughness: 0.3 });
  M.brass = std({ color: new T.Color(0.93, 0.7, 0.42), metalness: 0.85, roughness: 0.34 });
  M.black = std({ color: "#3a3540", metalness: 0.3, roughness: 0.42 });
  M.trim = std({ color: "#fff3dc", roughness: 0.7 }); // painted wood: window frames, rails, the edges of the floors
  M.mint = std({ color: "#7cc9b4", roughness: 0.6 });
  M.glass = std({
    color: "#cfe6e2",
    transparent: true,
    opacity: 0.06,
    roughness: 0.04,
    metalness: 0.1,
    envMapIntensity: 1.3,
    depthWrite: false,
    side: T.DoubleSide,
  });
  M.glow = new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  M.leaf = std({ vertexColors: true, roughness: 0.5, side: T.DoubleSide });
  let F = null;
  const at3 = (x, y, z, r, f) => {
    const o = F;
    F = new T.Matrix4().makeRotationY(r).setPosition(x, y, z);
    f();
    F = o;
  };
  const bins = new Map(),
    add = (m, g, p, r, c, turn) => {
      place(g, p, r);
      if (g.index) g = g.toNonIndexed();
      const mat = M[m],
        t = mat.userData.tile;
      if (mat.vertexColors) g = paintGeo(g, c || "#ffffff");
      if (t) {
        const a = g.attributes.position,
          n = g.attributes.normal,
          u = g.attributes.uv;
        for (let i = 0; i < a.count; i++) {
          const X = Math.abs(n.getX(i)),
            Y = Math.abs(n.getY(i)),
            Z = Math.abs(n.getZ(i)),
            x = a.getX(i),
            y = a.getY(i),
            z = a.getZ(i);
          let s, q;
          if (Y >= X && Y >= Z) {
            s = x;
            q = z;
          } else if (X > Z) {
            s = z;
            q = y;
          } else {
            s = x;
            q = y;
          }
          if (turn) [s, q] = [q, s];
          u.setXY(i, s / t[0], q / t[1]);
        }
      }
      for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv", "color"].includes(k)) g.deleteAttribute(k);
      if (F) g.applyMatrix4(F);
      if (!bins.has(m)) bins.set(m, []);
      bins.get(m).push(g);
    };
  const B = (m, x, y, z, w, h, d, o = {}) =>
    add(
      m,
      (o.r ?? 0.02) <= 0.006
        ? new T.BoxGeometry(w, h, d)
        : new RoundedBoxGeometry(w, h, d, (o.r ?? 0.02) <= 0.02 ? 1 : 2, Math.min(o.r ?? 0.02, w / 2.01, h / 2.01, d / 2.01)),
      [x, y, z],
      o.rot,
      o.c,
      o.turn,
    );
  const Y = (m, x, y, z, a, b, h, o = {}) => add(m, new T.CylinderGeometry(a, b, h, o.n || 24), [x, y, z], o.rot, o.c),
    O = (m, x, y, z, r, c) => add(m, new T.SphereGeometry(r, 18, 12), [x, y, z], 0, c);
  let sd = 11;
  const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647,
    pick = (a) => a[(rnd() * a.length) | 0];
  // Soft contact shade under things
  const blur = (() => {
    const c = cnv(128),
      x = c.getContext("2d"),
      d = x.createImageData(128, 128);
    for (let j = 0; j < 128; j++)
      for (let i = 0; i < 128; i++) {
        const f = (v) => {
          const t = Math.min(1, Math.min(v, 127 - v) / 34);
          return t * t * (3 - 2 * t);
        };
        d.data[(j * 128 + i) * 4 + 3] = 255 * f(i) * f(j);
      }
    x.putImageData(d, 0, 0);
    return tex(c);
  })();
  M.shade = new T.MeshBasicMaterial({ map: blur, color: 0, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const shade = (x, z, w, d, y = 0.012) => add("shade", new T.PlaneGeometry(w, d), [x, y, z], [-PI / 2, 0, 0]);
  const pools = [],
    pool = (x, y, z, s, c, a, rot = [-PI / 2, 0, 0]) => {
      const v = new T.Vector3(x, y, z);
      if (F) v.applyMatrix4(F);
      pools.push([v.x, v.y, v.z, s, c, a, rot]);
    };

  // Windows: a hole in the wall with a frame. What is outside is the real little world.
  const windowAt = (x, w) => {
    B("glass", x, 1.62, -0.08, w, 1.35, 0.01, { r: 0 });
    B("trim", x, 0.92, 0.05, w + 0.16, 0.06, 0.14, { turn: 1 });
    B("trim", x, 2.32, 0.03, w + 0.14, 0.07, 0.07, { turn: 1 });
    for (const k of [-1, 1]) B("trim", x + k * (w / 2 + 0.035), 1.62, 0.03, 0.07, 1.42, 0.07);
    B("trim", x, 1.62, 0.025, 0.035, 1.36, 0.04);
    B("trim", x, 1.75, 0.025, w, 0.03, 0.04, { turn: 1 });
  };
  // Things
  const plant = (x, z, s = 1, pot = "#d9d0c2") => {
    const pts = [
      [0.001, 0],
      [0.13, 0],
      [0.17, 0.05],
      [0.19, 0.3],
      [0.2, 0.34],
      [0.17, 0.34],
      [0.165, 0.3],
      [0.001, 0.29],
    ].map((p) => new T.Vector2(p[0] * s, p[1] * s));
    add("gloss", new T.LatheGeometry(pts, 28), [x, 0.01, z], 0, pot);
    Y("soft", x, 0.3 * s, z, 0.165 * s, 0.16 * s, 0.02, { c: "#3a2a20" });
    shade(x, z, 0.8 * s, 0.8 * s);
    for (let i = 0; i < 22; i++) {
      const L = (0.45 + rnd() * 0.5) * s,
        w = (0.07 + rnd() * 0.05) * s,
        g = new T.PlaneGeometry(w * 2, L, 4, 8),
        a = g.attributes.position,
        b = 0.35 + rnd() * 0.9;
      for (let k = 0; k < a.count; k++) {
        const t = a.getY(k) / L + 0.5,
          u = a.getX(k) / w,
          ww = Math.sin(PI * Math.min(1, t * 0.92 + 0.06)) ** 0.8,
          an = b * t;
        a.setXYZ(k, u * w * ww, Math.cos(an * 0.9) * t * L, Math.sin(an) * t * L * 0.8 + Math.abs(u) * w * ww * 0.35);
      }
      g.computeVertexNormals();
      add("leaf", g, [x, 0.32 * s, z], [0, i * 2.4 + rnd(), 0], pick(["#3f7a4e", "#4f8f58", "#2f6844", "#639f5e"]));
    }
  };
  const lampOn = (x, y, z) => {
    Y("brass", x, y + 0.012, z, 0.075, 0.085, 0.024);
    Y("brass", x, y + 0.17, z, 0.009, 0.009, 0.32);
    add("glow", new T.CylinderGeometry(0.06, 0.11, 0.13, 24, 1, true), [x, y + 0.36, z], 0, "#ffdc9e");
    Y("brass", x, y + 0.43, z, 0.012, 0.012, 0.03);
    pool(x, y + 0.006, z, 0.95, "#ffb765", 0.55);
    pool(x, y + 0.36, z, 0.8, "#ffb765", 0.34, "face");
  };
  const chair = (x, z, r, c = "#33363d") => {
    const s = Math.sin(r),
      k = Math.cos(r),
      q = (a, b) => [x + a * k + b * s, z - a * s + b * k];
    const R = [0, r, 0];
    B("soft", x, 0.47, z, 0.5, 0.09, 0.48, { rot: R, c, r: 0.04 });
    const b = q(0, -0.25);
    B("soft", b[0], 0.86, b[1], 0.46, 0.58, 0.075, { rot: R, c, r: 0.036 });
    const n = q(0, -0.29);
    B("black", n[0], 0.62, n[1], 0.06, 0.36, 0.03, { rot: R });
    for (const e of [-1, 1]) {
      const p = q(e * 0.28, -0.03);
      B("black", p[0], 0.67, p[1], 0.05, 0.03, 0.26, { rot: R, r: 0.012 });
      B("black", p[0], 0.56, p[1], 0.03, 0.2, 0.03, { rot: R });
    }
    Y("steel", x, 0.27, z, 0.026, 0.026, 0.34);
    for (let i = 0; i < 5; i++) {
      const a = i * PI * 0.4 + r;
      B("black", x + Math.sin(a) * 0.14, 0.085, z + Math.cos(a) * 0.14, 0.04, 0.03, 0.3, { rot: [0, a, 0], r: 0.01 });
      O("black", x + Math.sin(a) * 0.27, 0.035, z + Math.cos(a) * 0.27, 0.032);
    }
    shade(x, z, 0.95, 0.95);
  };
  const books = (x, y, z, w, al = 1) => {
    let a = 0;
    while (a < w - 0.05) {
      const t = 0.022 + rnd() * 0.03,
        h = 0.17 + rnd() * 0.09;
      B("paint", x + a + t / 2, y + h / 2, z, t, h, 0.16, {
        c: pick(["#a8483a", "#d2a24a", "#3f6a56", "#35557c", "#efe7d8", "#6d4a6a", "#c9774a", "#24272e"]),
        r: 0.004,
        rot: [0, 0, rnd() > 0.9 ? 0.12 : 0],
      });
      a += t + 0.003;
    }
  };
  const shelf = (x, y, z, w) => {
    B("walnut", x, y, z, w, 0.035, 0.24, { turn: 1, r: 0.008 });
    for (const k of [-1, 1]) B("brass", x + k * (w / 2 - 0.1), y - 0.06, z - 0.06, 0.015, 0.1, 0.12, { r: 0.003 });
  };
  const scr = (draw) => {
    const c = cnv(512, 300),
      x = c.getContext("2d");
    x.fillStyle = "#10141d";
    x.fillRect(0, 0, 512, 300);
    draw(x);
    return new T.MeshBasicMaterial({ map: tex(c, 1), toneMapped: false });
  };
  const code = scr((x) => {
    let n = 5;
    const r = () => (n = (n * 16807) % 2147483647) / 2147483647;
    for (let j = 0; j < 17; j++) {
      let a = 24 + ((j * 5) % 4) * 16;
      while (a < 330 + r() * 140) {
        const w = 16 + r() * 60;
        x.fillStyle = ["#7aa7ff", "#86e29b", "#f1c26a", "#c9cbd4", "#e79be8"][(r() * 5) | 0];
        x.fillRect(a, 18 + j * 16, w, 7);
        a += w + 9;
      }
    }
  });
  const board = scr((x) => {
    x.font = "600 26px Archivo,sans-serif";
    x.fillStyle = "#f4f4f5";
    x.fillText("Homelab, this week", 26, 46);
    [
      ["#86e29b", 0.92],
      ["#7aa7ff", 0.66],
      ["#f1c26a", 0.41],
      ["#e79be8", 0.74],
    ].forEach(([c, v], i) => {
      x.fillStyle = "#262c39";
      x.fillRect(26, 74 + i * 30, 210, 14);
      x.fillStyle = c;
      x.fillRect(26, 74 + i * 30, 210 * v, 14);
    });
    x.strokeStyle = "#7aa7ff";
    x.lineWidth = 5;
    x.beginPath();
    for (let i = 0; i <= 22; i++) x.lineTo(270 + i * 10, 150 - Math.sin(i * 0.7) * 22 - i * 2.2 + Math.cos(i * 1.9) * 9);
    x.stroke();
    for (let i = 0; i < 14; i++) {
      x.fillStyle = i == 9 ? "#f1c26a" : "#3c4558";
      const h = 20 + ((i * 53) % 60);
      x.fillRect(26 + i * 33, 276 - h, 22, h);
    }
  });
  M.code = code;
  M.board = board;
  const art = (x, y, z, w, h, k, ry = 0) => {
    const n = "art" + k;
    if (!M[n]) {
      const c = cnv(160, 200),
        g = c.getContext("2d"),
        P = [
          ["#e9dcc4", "#c2683f", "#2f4a5c"],
          ["#dfe5dc", "#4c7a5c", "#e0b04b"],
          ["#efe0d2", "#6d4a6a", "#d98a5b"],
          ["#d9e2ea", "#35557c", "#e6b36a"],
        ][k % 4];
      g.fillStyle = P[0];
      g.fillRect(0, 0, 160, 200);
      g.fillStyle = P[1];
      g.beginPath();
      k % 2 ? g.arc(80, 84, 44, 0, 7) : g.ellipse(64, 120, 38, 64, 0.4, 0, 7);
      g.fill();
      g.fillStyle = P[2];
      g.beginPath();
      k % 2 ? g.rect(24, 124, 112, 16) : g.arc(108, 66, 24, 0, 7);
      g.fill();
      M[n] = std({ map: tex(c, 1), roughness: 0.8 });
    }
    const s = Math.sin(ry),
      c = Math.cos(ry);
    B("walnut", x + s * 0.015, y, z + c * 0.015, w + 0.07, h + 0.07, 0.03, { rot: [0, ry, 0], r: 0.006 });
    add(n, new T.PlaneGeometry(w, h), [x + s * 0.034, y, z + c * 0.034], [0, ry, 0]);
  };
  const TINT = ["#4f9fe0", "#45b07c", "#f0814f", "#9a7ce0", "#ee6f95", "#f0b53c"];
  // ---- The building, seen from the front. 18 m wide, 5.4 m deep, four floors of 3.2 m. The front is open.
  const FH = 3.2;
  let NF = plan.floors,
    t0 = NF - 1,
    TOP = FH * NF,
    bld = null;
  const flat = (m, x0, z0, x1, z1, y, h = 0.04, o = {}) => B(m, (x0 + x1) / 2, y - h / 2, (z0 + z1) / 2, x1 - x0, h, z1 - z0, { r: 0, ...o });
  const tintWall = (n, c) => {
    if (!M[n]) {
      M[n] = M.plaster.clone();
      M[n].userData.tile = [2.2, 2.2];
      M[n].color = new T.Color(c);
    }
    return n;
  };
  const WALLS = ["#a9d3f2", "#aee0bd", "#ffc9a3", "#d3c2f5", "#ffbfd0", "#ffe08f"];
  const core = [
    [6, 2.9, 12, 5.4],
    [8.2, 0, 8.9, 2.9],
    [6, 0, 6.4, 2.9],
    [6.4, 2.4, 8.2, 2.9],
    [6.4, 0, 8.2, 0.6],
    [8.9, 0, 12, 0.65],
    [11.9, 0.65, 12, 2.9],
  ];
  const soft = (() => {
    const c = cnv(128),
      x = c.getContext("2d"),
      g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "#fff");
    g.addColorStop(0.35, "#fff7");
    g.addColorStop(1, "#fff0");
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  })();
  const leaf = std({ color: "#bcd3d8", metalness: 0.5, roughness: 0.22, transparent: true, opacity: 0.42 });
  const ON = new T.Color("#ffd070"),
    OFFC = new T.Color("#3a3c42");
  const sheet = new T.Mesh(new T.BoxGeometry(0.21, 0.004, 0.29), std({ color: "#fffdf6", roughness: 0.8 }));
  sheet.position.set(14, 0.68, 0.85);
  sheet.visible = false;
  S.add(sheet);
  // Light: a low sun shining in through the open front, a cool sky, lamps in the rooms
  const sun = new T.DirectionalLight("#fff0d2", 2.2),
    dome = new T.HemisphereLight("#dff2ff", "#cbb58a", 1.5);
  sun.position.set(-3, 15.5, 24);
  sun.target.position.set(9, 5.4, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1536 : 3072, small ? 1536 : 3072);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 11, bottom: -11, near: 6, far: 46 });
  sun.shadow.radius = 3.5;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  S.add(sun, sun.target, dome);
  // Two lamps a floor while the building is low, one a floor when it is tall
  let pts0 = [];
  const lamps = () => {
    pts0.forEach((l) => S.remove(l));
    pts0 = [];
    const pt = (x, y, z, c, i, d) => {
      const l = new T.PointLight(c, i, d, 1.7);
      l.position.set(x, y, z);
      l.userData.full = i;
      S.add(l);
      pts0.push(l);
    };
    if (!small && NF <= 6)
      for (const f of all())
        for (const x of [3, 15])
          pt(x, f * FH + 2.2, 2.5, f == 1 ? (x == 3 ? "#7fa6ff" : "#ffbf7a") : x == 15 && (!f || f < t0) ? "#ffc78a" : "#ffb765", 13, 8);
    else {
      const n = Math.min(NF, small ? 5 : 9);
      for (let k = 0; k < n; k++) pt(9, (n == 1 ? 0 : (k * t0) / (n - 1)) * FH + 2.2, 4.4, "#ffc78a", 17, 11);
    }
    const h = TOP / 2 + 3;
    Object.assign(sun.shadow.camera, { top: h + 2, bottom: -h - 2, left: -15, right: 15, near: 4, far: 60 + TOP });
    sun.position.set(-3, TOP / 2 + 9, 24 + TOP * 0.1);
    sun.target.position.set(9, TOP / 2 - 1, 2);
    sun.shadow.camera.updateProjectionMatrix();
  };
  // The world around the building, and what the time of day does to the light
  const town = makeWorld({ small, month: new Date().getMonth() });
  S.add(town.group);
  town.tick(0);
  const hands = [
    [0.11, 0.4, 4.79],
    [0.075, 0.58, 4.81],
  ].map(([w, l, z]) => {
    const h = new T.Mesh(new RoundedBoxGeometry(w, l, 0.03, 2, 0.014).translate(0, l / 2 - 0.05, 0), std({ color: "#6b4636", roughness: 0.6 }));
    h.userData.z = z;
    S.add(h);
    return h;
  });
  let clock = -1;
  const daylight = () => {
    const now = new Date(),
      minute = now.getHours() * 60 + now.getMinutes();
    if (minute === clock) return false;
    clock = minute;
    const { night, gold } = town.light(minute / 60),
      day = 1 - night,
      c = new T.Color();
    hands[0].rotation.z = (-minute / 720) * 2 * PI;
    hands[1].rotation.z = (-(minute % 60) / 60) * 2 * PI;
    sun.color.set("#fff1d6").lerp(c.set("#ffc08a"), gold * 0.8).lerp(c.set("#9fb4ff"), night);
    sun.intensity = 0.75 + 1.55 * day;
    dome.color.set("#e6f5ff").lerp(c.set("#ffd9c4"), gold * 0.6).lerp(c.set("#8f9ce0"), night);
    dome.groundColor.set("#d9c79c").lerp(c.set("#7a6a80"), night);
    dome.intensity = 1.25 + 0.5 * day;
    S.environmentIntensity = 0.16 + 0.2 * day;
    for (const l of pts0) l.intensity = l.userData.full * (0.7 + 0.3 * night);
    bld?.traverse((o) => {
      if (o.userData.full) o.material.opacity = o.userData.full * (0.25 + 0.75 * night);
    });
    return true;
  };
  // The elevator: a glass cab, sliding doors on every floor, a light that shows where it is
  const cab = new T.Group();
  {
    const m = (g, mat, x, y, z, shadow) => {
      const o = new T.Mesh(g, mat);
      o.position.set(x, y, z);
      o.castShadow = !!shadow;
      o.receiveShadow = true;
      cab.add(o);
    };
    m(new T.BoxGeometry(1.62, 0.07, 1.6), M.walnut, 0, -0.005, 0, 1);
    m(new T.BoxGeometry(1.62, 0.07, 1.6), M.black, 0, 2.32, 0, 1);
    m(new T.BoxGeometry(1.62, 2.3, 0.04), std({ color: "#c9a77c", roughness: 0.5 }), 0, 1.15, -0.78);
    m(new T.BoxGeometry(0.012, 2.3, 1.6), M.glass, -0.8, 1.15, 0);
    m(new T.BoxGeometry(0.012, 2.3, 1.6), M.glass, 0.8, 1.15, 0);
    m(new T.BoxGeometry(1.1, 0.02, 0.9), new T.MeshBasicMaterial({ color: "#fff1d6", toneMapped: false }), 0, 2.275, 0);
    m(new T.BoxGeometry(1.4, 0.035, 0.035), M.brass, 0, 0.95, -0.72);
    for (const x of [-0.79, 0.79]) for (const z of [-0.78, 0.78]) m(new T.BoxGeometry(0.04, 2.3, 0.04), M.black, x, 1.15, z);
  }
  const rope = new T.Mesh(new T.CylinderGeometry(0.014, 0.014, 1, 6), M.black);
  S.add(rope);
  cab.position.set(7.3, 0, 1.5);
  S.add(cab);
  let gates = [],
    leds,
    blink;
  const upper = () => Array.from({ length: NF - 2 }, (_, k) => k + 2),
    all = () => Array.from({ length: NF }, (_, k) => k);
  // Builds everything that stands still, for as many floors as the plan asks for
  const raise = () => {
    if (bld) {
      S.remove(bld);
      bld.traverse((o) => {
        o.geometry?.dispose();
        if (o.userData.own) o.material.dispose();
      });
    }
    bld = new T.Group();
    S.add(bld);
    sd = 11;
    pools.length = 0;
    NF = plan.floors;
    t0 = NF - 1;
    TOP = FH * NF;
    // Slabs, with holes for the elevator and the stairs above the ground floor
    for (const f of all()) {
      const y = f * FH,
        parts = f ? [[0, 0, 6, 5.4], ...core, [12, 0, 18, 5.4]] : [[0, 0, 18, 5.4]];
      for (const p of parts) {
        if (f) {
          flat("paint", ...p, y - 0.02, 0.24, { c: "#fff3dc" });
        }
      }
      flat(f == 1 ? "tile" : "oak", 0, 0, 6, 3.9, y, 0.03, { turn: 1 });
      if (f == 1) flat("tweed", 12, 0, 18, 3.9, y, 0.03);
      else if (f == t0) flat("walnut", 12, 0, 18, 5.4, y, 0.03, { turn: 1 });
      else flat("oak", 12, 0, 18, 3.9, y, 0.03, { turn: 1 });
      for (const p of f ? core : [[6, 0, 12, 3.9]]) flat("terrazzo", ...p, y, 0.03);
      flat("terrazzo", 0, 3.9, f == t0 ? 12 : 18, 5.4, y, 0.032);
      B("trim", 9, y - 0.13, 5.44, 18.3, 0.3, 0.12, { r: 0.05 });
      if (f) for (let i = 0; i < 30; i++) Y("paint", 0.3 + i * 0.6, y - 0.27, 5.5, 0.3, 0.3, 0.05, { c: i % 2 ? "#fffaf0" : "#7cc9b4", rot: [PI / 2, 0, 0], n: 16 });
    }
    // Over the left and middle a roof of round tiles, with a clock tower above the elevator
    flat("paint", -0.1, -0.1, 12.1, 5.4, TOP + 0.12, 0.26, { c: "#fff3dc" });
    B("trim", 6, TOP + 0.02, 5.46, 12.5, 0.34, 0.16, { r: 0.06 });
    const snow = town.snow,
      UP = 2.3,
      REACH = 3.25,
      slope = Math.atan2(UP, REACH),
      shell = Math.hypot(UP, REACH);
    for (const x of [0.02, 11.98]) {
      const g = new T.Shape([new T.Vector2(-2.9, 0), new T.Vector2(2.9, 0), new T.Vector2(0, UP - 0.15)]);
      add("paint", new T.ExtrudeGeometry(g, { depth: 0.16, bevelEnabled: false }).translate(0, 0, -0.08), [x, TOP + 0.14, 2.65], [0, PI / 2, 0], "#ffe7b8");
    }
    for (const k of [-1, 1]) B("paint", 6, TOP + 0.14 + UP / 2, 2.65 + (k * REACH) / 2, 12.9, 0.16, shell, { c: "#e06a4c", rot: [k * slope, 0, 0], r: 0.05 });
    for (let j = 0; j < 7; j++)
      for (let i = 0; i < 26; i++) {
        const down = (j + 0.45) / 7,
          x = -0.25 + (i + (j % 2 ? 0.5 : 0)) * 0.5;
        if (x > 12.4) continue;
        add(
          "paint",
          new T.CylinderGeometry(0.29, 0.29, 0.07, 12),
          [x, TOP + 0.27 + UP * (1 - down), 2.65 + REACH * down + 0.06],
          [slope + 0.08, 0, 0],
          snow && (j < 5 || (i * 7 + j) % 3) ? "#f7fbff" : ["#ef7d5b", "#e8704f", "#f48d69"][(i * 5 + j * 3) % 3],
        );
      }
    Y("paint", 6, TOP + 0.2 + UP, 2.65, 0.2, 0.2, 13, { c: snow ? "#f7fbff" : "#fff3dc", rot: [0, 0, PI / 2] });
    B("paint", 2.3, TOP + 2.2, 1.9, 0.95, 2, 0.95, { c: "#d99a7a", r: 0.06 });
    B("paint", 2.3, TOP + 3.22, 1.9, 1.15, 0.2, 1.15, { c: snow ? "#f7fbff" : "#fff3dc", r: 0.06 });
    B("paint", 7.3, TOP + 1.7, 3.5, 2.5, 3.4, 2.3, { c: "#fff0cf", r: 0.1 });
    for (const k of [-1, 1]) B("trim", 7.3 + k * 1.18, TOP + 1.7, 4.62, 0.24, 3.4, 0.16, { r: 0.05 });
    B("mint", 7.3, TOP + 3.42, 3.5, 2.9, 0.24, 2.7, { r: 0.08 });
    add("paint", new T.ConeGeometry(1.95, 1.7, 4), [7.3, TOP + 4.36, 3.5], [0, PI / 4, 0], snow ? "#f7fbff" : "#4fb39f");
    Y("brass", 7.3, TOP + 5.35, 3.5, 0.03, 0.05, 0.5);
    O("brass", 7.3, TOP + 5.62, 3.5, 0.13);
    Y("trim", 7.3, TOP + 2.3, 4.66, 0.88, 0.88, 0.12, { rot: [PI / 2, 0, 0], n: 40 });
    Y("paint", 7.3, TOP + 2.3, 4.7, 0.74, 0.74, 0.12, { c: "#fffdf4", rot: [PI / 2, 0, 0], n: 40 });
    for (let k = 0; k < 12; k++) O("paint", 7.3 + Math.sin((k * PI) / 6) * 0.6, TOP + 2.3 + Math.cos((k * PI) / 6) * 0.6, 4.765, k % 3 ? 0.035 : 0.06, "#8b5e45");
    hands.forEach((h) => h.position.set(7.3, TOP + 2.3, h.userData.z));
    // Outside and back walls, dividing walls
    B("plaster", -0.09, TOP / 2, 2.62, 0.18, TOP, 5.5);
    B("plaster", 18.09, (FH * t0) / 2, 2.62, 0.18, FH * t0, 5.5);
    const back = (x0, x1, f, m, win) => {
      const y = f * FH,
        h = FH - 0.26;
      let from = x0;
      for (const [x, w] of [...win].sort((a, b) => a[0] - b[0])) {
        B(m, (from + x - w / 2) / 2, y + h / 2, -0.08, x - w / 2 - from, h, 0.16, { r: 0 });
        B(m, x, y + 0.945 / 2, -0.08, w, 0.945, 0.16, { r: 0 });
        B(m, x, y + (2.295 + h) / 2, -0.08, w, h - 2.295, 0.16, { r: 0 });
        from = x + w / 2;
      }
      B(m, (from + x1) / 2, y + h / 2, -0.08, x1 - from, h, 0.16, { r: 0 });
      B("walnut", (x0 + x1) / 2, y + 0.06, 0.012, x1 - x0, 0.12, 0.024, { r: 0, turn: 1 });
      for (const [x, w] of win) at3(0, y, 0, 0, () => windowAt(x, w));
    };
    const wall = (x, f) => {
      B("plaster", x, f * FH + (FH - 0.26) / 2, 1.95, 0.1, FH - 0.26, 3.9, { r: 0 });
      B("trim", x, f * FH + (FH - 0.26) / 2, 3.91, 0.16, FH - 0.26, 0.08, { r: 0.03 });
    };
    for (const [x, f] of [
      [6, 0],
      [12, 0],
      [6, 1],
      [12, 1],
      ...upper().flatMap((f) => [
        [3, f],
        [6, f],
        ...(f < t0
          ? [
              [12, f],
              [15, f],
            ]
          : []),
      ]),
    ])
      wall(x, f);
    // The wall to the terrace needs a doorway, so it is built in pieces below
    B("plaster", 12, FH * t0 + 1.47, 1.95, 0.14, FH - 0.26, 3.9, { r: 0 });
    B("plaster", 12, FH * t0 + 2.55, 4.65, 0.14, 0.78, 1.5, { r: 0 });
    // Glass fronts with doorways, and a glass rail along each upper corridor
    const front = (x0, x1, f, doors) => {
      const y = f * FH,
        h = 2.3;
      let s = x0;
      const run = (a, b) => {
        if (b - a < 0.06) return;
        const c = (a + b) / 2,
          l = b - a;
        B("trim", c, y + 0.06, 3.9, l, 0.12, 0.09, { r: 0.01, turn: 1 });
        B("glass", c, y + h / 2, 3.9, l, h - 0.1, 0.012, { r: 0 });
        const n = Math.max(1, Math.round(l / 1.3));
        for (let i = 0; i <= n; i++) B("trim", a + (l * i) / n, y + h / 2, 3.9, 0.05, h, 0.05, { r: 0.005 });
        shade(c, 3.9, l + 0.2, 0.5, y + 0.012);
      };
      for (const d of doors) {
        run(s, d - 0.42);
        for (const k of [-1, 1]) B("trim", d + k * 0.42, y + h / 2, 3.9, 0.08, h, 0.12, { r: 0.01 });
        s = d + 0.42;
      }
      run(s, x1);
      B("trim", (x0 + x1) / 2, y + h, 3.9, x1 - x0, 0.07, 0.07, { r: 0.006 });
      B("glass", (x0 + x1) / 2, y + (h + 2.94) / 2, 3.9, x1 - x0, 0.62, 0.012, { r: 0 });
    };
    front(0, 6, 0, [3.5]);
    front(12, 18, 0, [14.6]);
    front(0, 6, 1, [4.9]);
    front(12, 18, 1, [13.1]);
    for (const f of upper()) {
      front(0, 3, f, [2.5]);
      front(3, 6, f, [3.5]);
      if (f < t0) {
        front(12, 15, f, [14.5]);
        front(15, 18, f, [15.5]);
      }
    }
    for (let f = 1; f < NF; f++) {
      const y = f * FH;
      B("glass", 9, y + 0.5, 5.36, 18, 0.9, 0.012, { r: 0 });
      B("trim", 9, y + 0.98, 5.36, 18, 0.07, 0.07, { r: 0.012 });
      for (let i = 0; i <= 6; i++) B("trim", i * 3, y + 0.5, 5.36, 0.06, 0.96, 0.05, { r: 0.004 });
    }
    // Ceiling lights
    for (const [x, z, f, w] of [
      [1.5, 2, 0, 1],
      [4.4, 2, 0, 1],
      [13.6, 2, 0, 1],
      [16.4, 2, 0, 1],
      [3, 2, 1, 1.6],
      ...upper().flatMap((f) => [1.5, 4.5, ...(f < t0 ? [13.5, 16.5] : [])].map((x) => [x, 1.9, f, 0.9])),
      ...all().flatMap((f) => [[2.2, 4.6, f, 0.7], [9.2, 4.4, f, 0.8], ...(f < t0 ? [[15.6, 4.6, f, 0.7]] : [])]),
    ]) {
      const y = f * FH + FH - 0.27;
      B("glow", x, y, z, w, 0.025, 0.09, { c: f == 1 && x == 3 ? "#cfe0ff" : "#fff0d4", r: 0.01 });
      pool(x, f * FH + 0.02, z, 2.6, f == 1 && x == 3 ? "#8fb2ff" : "#ffcf94", 0.16);
    }
    // Elevator shaft
    for (const f of all()) {
      const y = f * FH;
      for (const x of [6.42, 8.18]) for (const z of [0.62, 2.4]) B("mint", x, y + 1.6, z, 0.09, FH, 0.09, { r: 0.008 });
      B("mint", 7.3, y + 2.42, 2.42, 1.8, 0.3, 0.07, { r: 0.01 });
      B("brass", 7.3, y + 2.26, 2.45, 1.24, 0.03, 0.05, { r: 0.005 });
      for (const k of [-1, 1]) {
        B("steel", 7.3 + k * 0.76, y + 1.13, 2.42, 0.26, 2.26, 0.05, { r: 0.006 });
      }
      B("glass", 6.42, y + 1.6, 1.5, 0.012, FH, 1.7, { r: 0 });
      B("glass", 8.18, y + 1.6, 1.5, 0.012, FH, 1.7, { r: 0 });
      B("mint", 8.07, y + 1.12, 2.455, 0.07, 0.16, 0.02, { r: 0.006 });
      B("plaster", 7.3, y + 1.6, 0.05, 2.6, FH, 0.1, { r: 0 });
    }
    // Stairs: up along the front, turn on the landing, back along the wall
    for (let f = 0; f < t0; f++) {
      const y = f * FH,
        n = 9,
        rise = 1.6 / n,
        run = 2.2 / n,
        sl = Math.atan2(1.6, 2.2),
        L = Math.hypot(1.6, 2.2);
      for (let i = 0; i < n; i++) {
        B("walnut", 8.9 + (i + 0.5) * run, y + (i + 1) * rise - 0.025, 2.3, run + 0.03, 0.05, 1.02, { r: 0.012, turn: 0 });
        B("walnut", 11.1 - (i + 0.5) * run, y + 1.6 + (i + 1) * rise - 0.025, 1.2, run + 0.03, 0.05, 1.02, { r: 0.012 });
      }
      B("walnut", 11.5, y + 1.57, 1.75, 0.84, 0.06, 2.14, { r: 0.012, turn: 1 });
      for (const [z, k] of [
        [1.77, 1],
        [2.83, 1],
      ])
        B("trim", 10, y + 0.72, z, L, 0.16, 0.035, { rot: [0, 0, sl], r: 0.008 });
      for (const z of [0.67, 1.73]) B("trim", 10, y + 2.32, z, L, 0.16, 0.035, { rot: [0, 0, -sl], r: 0.008 });
      B("mint", 10, y + 1.78, 2.83, L, 0.035, 0.045, { rot: [0, 0, sl], r: 0.012 });
      B("mint", 11.5, y + 2.56, 2.83, 0.84, 0.035, 0.045, { r: 0.012 });
      for (let i = 0; i <= 5; i++) B("trim", 8.95 + i * 0.42, y + 0.95 + (i * 0.42 * 1.6) / 2.2, 2.83, 0.02, 1.7 - 0.05, 0.02, { r: 0.004 });
      for (const x of [11.12, 11.88]) {
        B("trim", x, y + 0.8, 2.8, 0.05, 1.6, 0.05, { r: 0.006 });
        B("trim", x, y + 2.1, 2.83, 0.02, 0.95, 0.02, { r: 0.004 });
      }
      shade(10.4, 2.3, 3, 1.3, y + 0.012);
      const Y2 = y + FH;
      B("mint", 10.4, Y2 + 0.98, 2.92, 3, 0.03, 0.04, { r: 0.01 });
      B("glass", 10.4, Y2 + 0.5, 2.92, 3, 0.9, 0.012, { r: 0 });
      for (let i = 0; i <= 3; i++) B("trim", 8.95 + i * 0.98, Y2 + 0.5, 2.92, 0.05, 0.96, 0.04, { r: 0.004 });
    }
    for (const f of all()) {
      back(8.3, 12, f, "plaster", []);
      if (f) at3(0, f * FH, 0, 0, () => art(10.6, 1.75, 0.02, 0.6, 0.76, f % 4));
    }

    // Desk set in its own frame: the person sits at 0,0 looking along +z
    const deskSet = (i) => {
      const dz = 0.74;
      B("walnut", 0, 0.735, dz, 1.6, 0.05, 0.72, { turn: 1, r: 0.014 });
      for (const a of [-1, 1]) {
        for (const b of [-0.29, 0.29]) B("black", a * 0.72, 0.36, dz + b, 0.04, 0.71, 0.04);
        B("black", a * 0.72, 0.03, dz, 0.05, 0.03, 0.64);
      }
      B("walnut", -0.52, 0.5, dz - 0.02, 0.38, 0.4, 0.55, { r: 0.01 });
      for (const y of [0.42, 0.58]) B("brass", -0.52, y, dz - 0.31, 0.12, 0.014, 0.02);
      shade(0, dz, 2.1, 1.2);
      for (const k of i == 0 || i == 2 ? [-0.31, 0.31] : [0]) {
        const rot = [0, k ? -k * 0.6 : 0, 0],
          mz = dz + 0.17;
        B("black", k, 1.08, mz, 0.58, 0.36, 0.028, { rot, r: 0.012 });
        add(i == 5 ? "board" : "code", new T.PlaneGeometry(0.545, 0.325), [k + Math.sin(rot[1]) * -0.017, 1.08, mz - 0.0165], [0, PI + rot[1], 0]);
        B("steel", k, 0.84, mz + 0.025, 0.045, 0.2, 0.02);
        B("steel", k, 0.766, mz + 0.02, 0.22, 0.012, 0.16, { r: 0.005 });
      }
      B("paint", 0.33, 0.773, dz - 0.19, 0.06, 0.024, 0.1, { c: "#e7e3da", r: 0.01 });
      B("paint", 0.6, 0.768, dz - 0.1, 0.21, 0.012, 0.29, { c: "#fbf8f1", r: 0.002, rot: [0, 0.2, 0] });
      lampOn(-0.62, 0.76, dz + 0.2);
      Y("gloss", 0.66, 0.8, dz + 0.22, 0.038, 0.034, 0.09, { c: TINT[i] });
      chair(0, -0.05, 0);
    };
    // Six private offices, 3 m wide. s mirrors every other one so doors sit next to each other
    plan.off.forEach(([l, f, s], n) => {
      const i = n % 6,
        y = f * FH,
        X = (d) => (s > 0 ? l + d : l + 3 - d);
      back(l, l + 3, f, tintWall("w" + i, WALLS[i]), [[X(2.0), 1.35]]);
      at3(X(1.62), y, 1.72, s > 0 ? -PI / 2 + 0.42 : PI / 2 - 0.42, () => deskSet(i));
      at3(0, y, 0, 0, () => {
        B("kilim", X(1.35), 0.012, 2.05, 2.3, 0.014, 2.1, { r: 0.005 });
        B("walnut", X(0.72), 0.36, 0.3, 1.1, 0.5, 0.42, { turn: 1 });
        B("brass", X(0.72), 0.06, 0.3, 0.95, 0.1, 0.3, { r: 0.004 });
        shelf(X(0.72), 1.5, 0.13, 1.0);
        books(X(0.72) - 0.45, 1.52, 0.12, 0.55);
        O("gloss", X(0.72) + 0.32, 1.59, 0.13, 0.07, TINT[i]);
        shelf(X(0.72), 1.95, 0.13, 1.0);
        books(X(0.72) - 0.1, 1.97, 0.12, 0.5);
        add(
          "gloss",
          new T.LatheGeometry(
            [
              [0.001, 0],
              [0.05, 0],
              [0.07, 0.08],
              [0.03, 0.17],
              [0.04, 0.2],
            ].map((p) => new T.Vector2(...p)),
            20,
          ),
          [X(0.72) - 0.35, 1.97, 0.13],
          0,
          "#d8cbb6",
        );
        plant(X(2.62), 0.42, 0.95, TINT[i]);
        const cx = X(0.72);
        if (i == 0) {
          B("black", cx, 0.77, 0.3, 0.32, 0.32, 0.28);
          for (let j = 0; j < 4; j++) {
            B("paint", cx, 0.67 + j * 0.07, 0.442, 0.28, 0.05, 0.006, { c: "#2c3038", r: 0.003 });
            O("glow", cx + 0.1, 0.67 + j * 0.07, 0.448, 0.009, j % 2 ? "#7aa7ff" : "#86e29b");
          }
        }
        if (i == 1) {
          O("gloss", cx, 0.86, 0.3, 0.15, "#4c86a0");
          Y("brass", cx, 0.65, 0.3, 0.07, 0.09, 0.04);
          add("brass", new T.TorusGeometry(0.17, 0.008, 8, 36), [cx, 0.86, 0.3], [0, 0.5, 0.4]);
        }
        if (i == 2) {
          B("paint", cx - 0.2, 0.71, 0.3, 0.36, 0.18, 0.2, { c: "#b5442f", r: 0.02 });
          B("steel", cx - 0.2, 0.84, 0.3, 0.2, 0.02, 0.03);
          for (let k = 0; k < 3; k++)
            B("paint", cx + 0.28, 0.63 + k * 0.035, 0.3, 0.3, 0.03, 0.22, { c: ["#efe7d8", "#d2a24a", "#efe7d8"][k], rot: [0, k * 0.1, 0], r: 0.004 });
        }
        if (i == 3)
          for (let k = 0; k < 12; k++)
            B("paint", cx - 0.22 + (k > 6 ? 0.42 : 0), 0.625 + (k % 7) * 0.022, 0.3, 0.24, 0.02, 0.31, {
              c: k % 2 ? "#fbf8f1" : "#efe7d8",
              rot: [0, rnd() * 0.2 - 0.1, 0],
              r: 0.002,
            });
        if (i == 4) {
          B("walnut", cx, 0.92, 0.24, 0.86, 0.6, 0.04, { turn: 1 });
          B("paint", cx, 0.92, 0.265, 0.78, 0.52, 0.01, { c: "#2d4a40", r: 0.004 });
          for (let k = 0; k < 4; k++) B("soft", cx - 0.06, 1.07 - k * 0.1, 0.273, 0.5 - k * 0.08, 0.016, 0.004, { c: "#e6ece4", r: 0.001 });
        }
        if (i == 5) {
          B("paint", cx, 0.92, 0.24, 0.9, 0.6, 0.03, { c: "#efe9dd", r: 0.006 });
          for (let k = 0; k < 8; k++)
            B("paint", cx - 0.32 + (k % 4) * 0.21, 1.05 - (k >> 2) * 0.24, 0.262, 0.15, 0.17, 0.01, {
              c: ["#f1d56a", "#9fd3b0", "#f0a58a", "#a9c2f0"][k % 4],
              r: 0.002,
            });
        }
      });
    });

    // Ground floor: lounge and print room
    back(0, 6, 0, tintWall("wl", "#ffe0a8"), [[4.75, 1.7]]);
    at3(0, 0, 0, 0, () => {
      B("walnut", 1.65, 0.44, 0.42, 2.7, 0.86, 0.6, { turn: 1 });
      B("terrazzo", 1.65, 0.895, 0.43, 2.8, 0.05, 0.68, { r: 0.012 });
      for (let k = 0; k < 4; k++) B("brass", 0.65 + k * 0.65, 0.72, 0.73, 0.18, 0.016, 0.02);
      shade(1.65, 0.5, 3.2, 1.2);
      B("black", 0.9, 1.13, 0.38, 0.42, 0.42, 0.4, { r: 0.035 });
      B("steel", 0.9, 0.96, 0.54, 0.34, 0.03, 0.24);
      B("steel", 0.9, 1.2, 0.59, 0.3, 0.05, 0.03);
      O("glow", 1.03, 1.26, 0.59, 0.014, "#ffcf8a");
      for (let k = 0; k < 5; k++)
        Y("gloss", 1.35 + k * 0.13, 0.965, 0.35 + (k % 2) * 0.12, 0.038, 0.032, 0.08, { c: ["#f3eee4", "#c2683f", "#3f7a5c", "#f3eee4", "#35557c"][k] });
      B("paint", 2.45, 1.0, 0.4, 0.3, 0.16, 0.28, { c: "#c79a63", r: 0.05 });
      for (let k = 0; k < 4; k++) O("soft", 2.37 + (k % 2) * 0.14, 1.1, 0.34 + (k >> 1) * 0.12, 0.055, "#c98544");
      for (const y of [1.55, 1.95]) {
        shelf(1.6, y, 0.13, 2.3);
        for (let k = 0; k < 9; k++)
          if (y < 1.7 || k % 2) Y("gloss", 0.65 + k * 0.24, y + 0.065, 0.13, 0.04, 0.034, 0.095, { c: ["#f3eee4", "#c2683f", "#d2a24a", "#3f7a5c"][k % 4] });
      }
      B("kilim", 4.35, 0.014, 2.5, 3.0, 0.016, 2.2, { r: 0.006, turn: 1 });
      const sf = (...a) => B("linen", ...a);
      sf(4.4, 0.27, 1.85, 2.2, 0.3, 0.9, { r: 0.07 });
      sf(4.4, 0.62, 1.5, 2.2, 0.66, 0.24, { r: 0.11 });
      for (const k of [-1, 1]) {
        sf(4.4 + k * 1.03, 0.42, 1.87, 0.22, 0.56, 0.9, { r: 0.1 });
        sf(4.4 + k * 0.45, 0.45, 1.93, 0.88, 0.17, 0.74, { r: 0.07 });
        B("soft", 4.4 + k * 0.7, 0.68, 1.72, 0.4, 0.38, 0.15, { c: k > 0 ? "#b5603c" : "#3f6a56", r: 0.07, rot: [-0.3, -k * 0.3, 0] });
      }
      for (const a of [-1, 1]) for (const b of [-0.33, 0.33]) Y("walnut", 4.4 + a * 0.95, 0.06, 1.87 + b, 0.025, 0.02, 0.12);
      shade(4.4, 1.9, 2.8, 1.6);
      Y("walnut", 4.4, 0.34, 3.05, 0.42, 0.42, 0.045, { n: 40 });
      for (let k = 0; k < 3; k++) Y("brass", 4.4 + Math.sin(k * 2.1) * 0.26, 0.17, 3.05 + Math.cos(k * 2.1) * 0.26, 0.014, 0.01, 0.32);
      shade(4.4, 3.05, 1.2, 1.2);
      B("paint", 4.32, 0.375, 3.0, 0.24, 0.025, 0.18, { c: "#35557c", r: 0.004, rot: [0, 0.4, 0] });
      Y("gloss", 4.62, 0.4, 3.14, 0.04, 0.03, 0.07, { c: "#f3eee4" });
      Y("brass", 5.72, 0.02, 1.5, 0.15, 0.16, 0.03);
      Y("brass", 5.72, 0.85, 1.5, 0.012, 0.012, 1.7);
      add("glow", new T.CylinderGeometry(0.15, 0.22, 0.28, 28, 1, true), [5.72, 1.72, 1.5], 0, "#ffd796");
      pool(5.6, 1.7, 1.5, 1.5, "#ffb765", 0.4, "face");
      plant(0.45, 3.3, 1.05, "#a8583f");
    });
    back(12, 18, 0, tintWall("wp", "#b5e3dd"), [[16.7, 1.5]]);
    at3(0, 0, 0, 0, () => {
      B("paint", 14.0, 0.34, 0.55, 0.86, 0.66, 0.62, { c: "#e3e5e8", r: 0.03 });
      B("paint", 14, 0.79, 0.55, 0.9, 0.24, 0.64, { c: "#cfd3d9", r: 0.03 });
      B("black", 14, 0.93, 0.53, 0.78, 0.04, 0.5);
      B("paint", 14, 0.66, 0.9, 0.6, 0.02, 0.28, { c: "#b9bec7", r: 0.006 });
      for (const y of [0.2, 0.42]) B("black", 14, y, 0.863, 0.55, 0.02, 0.01, { r: 0 });
      B("black", 14.32, 0.87, 0.88, 0.18, 0.12, 0.02);
      O("glow", 14.32, 0.87, 0.895, 0.016, "#86e29b");
      shade(14, 0.6, 1.6, 1.3);
      B("walnut", 12.75, 0.44, 0.42, 1.2, 0.86, 0.6, { turn: 1 });
      for (let k = 0; k < 4; k++)
        B("paint", 12.45 + (k % 2) * 0.5, 0.93 + (k >> 1) * 0.1, 0.4, 0.42, 0.09, 0.32, { c: k % 2 ? "#efe7d8" : "#d8b98a", r: 0.006 });
      shelf(12.8, 1.55, 0.14, 1.2);
      for (let k = 0; k < 3; k++) B("paint", 12.45 + k * 0.36, 1.67, 0.14, 0.28, 0.2, 0.2, { c: ["#35557c", "#b5603c", "#3f6a56"][k], r: 0.01 });
      art(14.05, 1.8, 0.02, 0.8, 0.62, 1);
      B("walnut", 16.6, 0.735, 1.35, 2.0, 0.05, 0.8, { turn: 1 });
      for (const a of [-1, 1]) for (const b of [-0.32, 0.32]) B("black", 16.6 + a * 0.92, 0.36, 1.35 + b, 0.04, 0.71, 0.04);
      shade(16.6, 1.35, 2.5, 1.3);
      for (let k = 0; k < 3; k++)
        B("paint", 16 + k * 0.42, 0.775 + k * 0.004, 1.3, 0.3, 0.03 + k * 0.012, 0.22, {
          c: ["#fbf8f1", "#d8b98a", "#fbf8f1"][k],
          rot: [0, 0.2 - k * 0.2, 0],
          r: 0.004,
        });
      B("black", 17.2, 0.83, 1.4, 0.18, 0.12, 0.1, { r: 0.02 });
      B("paint", 17.45, 0.3, 2.7, 0.5, 0.58, 0.5, { c: "#4d7a63", r: 0.05 });
      B("black", 17.45, 0.6, 2.7, 0.3, 0.02, 0.06);
      plant(12.45, 3.25, 1.05);
    });
    // Lobby
    at3(0, 0, 0, 0, () => {
      B("kilim", 9.4, 0.012, 4.65, 2.6, 0.012, 1.1, { r: 0.005, turn: 1 });
      plant(11.6, 3.5, 1.1, "#35557c");
      plant(6.25, 3.3, 0.85, "#a8583f");
    });
    for (const f of all().slice(1)) at3(0, f * FH, 0, 0, () => plant(11.65, 3.45, 0.95, ["#a8583f", "#d9d0c2", "#3f7a5c", "#c2963c"][f % 4]));
    // First floor: server room and meeting room
    back(0, 6, 1, tintWall("ws", "#a5b6ec"), []);
    at3(0, FH, 0, 0, () => {
      for (let k = 0; k < 5; k++) {
        const x = 0.95 + k * 0.88;
        B("black", x, 1.07, 0.6, 0.78, 2.14, 0.95, { r: 0.015 });
        for (let j = 0; j < 9; j++) {
          B("paint", x, 0.24 + j * 0.21, 1.078, 0.68, 0.17, 0.012, { c: j % 3 ? "#2b2f37" : "#22252b", r: 0.004 });
          for (let v = 0; v < 6; v++) B("black", x - 0.24 + v * 0.05, 0.24 + j * 0.21, 1.086, 0.028, 0.1, 0.004, { r: 0 });
        }
        B("steel", x + 0.355, 1.07, 1.08, 0.014, 2, 0.014, { r: 0 });
        shade(x, 0.65, 1.2, 1.4);
      }
      B("paint", 5.55, 0.8, 0.4, 0.5, 1.6, 0.5, { c: "#dfe2e6", r: 0.03 });
      for (let k = 0; k < 6; k++) B("black", 5.55, 0.5 + k * 0.07, 0.652, 0.36, 0.02, 0.01, { r: 0 });
      O("glow", 5.55, 1.3, 0.655, 0.018, "#86e29b");
      B("steel", 2.7, 2.5, 0.9, 4.6, 0.03, 0.3);
      for (let k = 0; k < 6; k++)
        B("paint", 2.7, 2.54, 0.8 + k * 0.04, 4.6, 0.02, 0.02, { c: ["#35557c", "#b5603c", "#d2a24a", "#3f6a56", "#35557c", "#a34b67"][k], r: 0.004 });
    });
    back(12, 18, 1, tintWall("wm", "#cdeab5"), [[17.0, 1.2]]);
    at3(0, FH, 0, 0, () => {
      B("walnut", 14.9, 0.735, 2.0, 2.7, 0.06, 1.1, { turn: 1, r: 0.028 });
      for (const k of [-1, 1]) {
        B("black", 14.9 + k * 0.9, 0.36, 2, 0.07, 0.7, 0.62);
        B("black", 14.9 + k * 0.9, 0.02, 2, 0.12, 0.03, 0.9);
      }
      shade(14.9, 2, 3.4, 1.9);
      chair(13.2, 2.0, PI / 2, "#6a4a3a");
      chair(16.6, 2.0, -PI / 2, "#6a4a3a");
      for (const x of [13.85, 14.55, 15.25, 15.95]) chair(x, 1.1, 0, "#6a4a3a");
      B("paint", 14.7, 1.5, 0.03, 3.2, 2.0, 0.05, { c: "#54483f", r: 0.01 });
      B("black", 14.7, 1.62, 0.08, 2.05, 1.2, 0.05, { r: 0.015 });
      add("board", new T.PlaneGeometry(1.98, 1.13), [14.7, 1.62, 0.107]);
      pool(14.7, 1.62, 0.12, 3.2, "#7aa7ff", 0.13, [0, 0, 0]);
      B("paint", 14.3, 0.772, 2.1, 0.21, 0.01, 0.29, { c: "#fbf8f1", r: 0.002, rot: [0, 0.4, 0] });
      B("paint", 15.5, 0.772, 2.15, 0.21, 0.01, 0.29, { c: "#fbf8f1", r: 0.002, rot: [0, -0.3, 0] });
      Y("gloss", 14.9, 0.81, 1.9, 0.09, 0.06, 0.09, { c: "#4c7a6a" });
      for (let k = 0; k < 9; k++)
        add("leaf", place(new T.SphereGeometry(0.05, 8, 6), [0, 0.1, 0], [0, 0, 0.5], [0.5, 1.4, 0.5]), [14.9, 0.83, 1.9], [0, k * 0.7, 0], "#5d9a5e");
      for (const x of [14.2, 15.6]) {
        Y("brass", x, 2.6, 2, 0.006, 0.006, 0.7, { n: 6 });
        add("glow", new T.SphereGeometry(0.14, 26, 18), [x, 2.2, 2], 0, "#ffe6b4");
        pool(x, 0.775, 2, 1.5, "#ffc37c", 0.5);
        pool(x, 2.2, 2.05, 1.1, "#ffb765", 0.4, "face");
      }
      plant(17.5, 0.5, 1.05, "#d9d0c2");
    });
    // Roof terrace
    at3(0, FH * t0, 0, 0, () => {
      B("glass", 15, 0.55, 0.02, 6, 1, 0.012, { r: 0 });
      B("brass", 15, 1.07, 0.02, 6, 0.03, 0.045);
      for (let i = 0; i < 5; i++) B("black", 12.1 + i * 1.47, 0.55, 0.02, 0.022, 1.05, 0.03, { r: 0.004 });
      B("glass", 17.96, 0.5, 2.7, 0.012, 0.95, 5.3, { r: 0 });
      B("brass", 17.96, 0.98, 2.7, 0.045, 0.03, 5.3);
      for (const x of [12.35, 17.7]) for (const z of [0.35, 3.7]) B("walnut", x, 1.42, z, 0.1, 2.84, 0.1, { r: 0.01 });
      for (const z of [0.35, 3.7]) B("walnut", 15.03, 2.86, z, 5.7, 0.13, 0.09, { turn: 1 });
      for (let i = 0; i < 8; i++) B("walnut", 12.45 + i * 0.74, 2.96, 2.02, 0.05, 0.1, 3.8, { r: 0.008 });
      for (const [z, o] of [
        [0.9, 0],
        [2.3, 0.4],
        [3.7, 0.15],
      ])
        for (let i = 0; i < 9; i++) {
          const t = i / 8,
            x = 12.4 + t * 5.3,
            y = 2.62 - Math.sin(t * PI * 2 + o) ** 2 * 0.2;
          O("glow", x, y, z, 0.042, "#ffdb95");
          Y("black", x, y + 0.06, z, 0.012, 0.014, 0.05, { n: 8 });
          if (i % 2 == 0) pool(x, y, z, 0.62, "#ffb765", 0.4, "face");
        }
      for (const x of [13.4, 15.0]) {
        B("walnut", x, 0.26, 0.42, 1.3, 0.5, 0.42, { turn: 1 });
        for (let k = 0; k < 4; k++) plant(x - 0.48 + k * 0.32, 0.42, 0.62, "#7a5439");
      }
      B("walnut", 16.6, 0.36, 1.5, 1.7, 0.09, 0.7, { turn: 1 });
      for (const k of [-1, 1]) B("black", 16.6 + k * 0.75, 0.16, 1.5, 0.05, 0.32, 0.6);
      B("linen", 16.6, 0.47, 1.52, 1.62, 0.14, 0.66, { r: 0.05 });
      B("linen", 16.6, 0.78, 1.2, 1.62, 0.5, 0.16, { r: 0.07 });
      B("soft", 17.1, 0.68, 1.36, 0.36, 0.34, 0.13, { c: "#c2683f", r: 0.06, rot: [-0.3, -0.3, 0] });
      shade(16.6, 1.5, 2.2, 1.2);
      Y("walnut", 15.25, 0.42, 1.9, 0.3, 0.3, 0.04, { n: 32 });
      Y("black", 15.25, 0.2, 1.9, 0.02, 0.02, 0.4);
      Y("black", 15.25, 0.015, 1.9, 0.18, 0.18, 0.02);
      Y("gloss", 15.3, 0.48, 1.86, 0.04, 0.03, 0.08, { c: "#c2683f" });
      plant(17.5, 4.9, 1.2);
      plant(12.55, 3.1, 1.1, "#35557c");
    });
    // Merge everything that never moves
    for (const [m, l] of bins) {
      if (!l.length) continue;
      const o = new T.Mesh(mergeGeometries(l.map((g) => (g.index ? g.toNonIndexed() : g))), M[m]);
      const plain = ["shade", "glow", "glass", "code", "board"].includes(m);
      o.castShadow = !plain;
      o.receiveShadow = !["shade", "glow", "code", "board"].includes(m);
      if (m == "shade") o.renderOrder = 1;
      if (m == "glass") o.renderOrder = 4;
      bld.add(o);
      l.length = 0;
    }
    for (const [x, y, z, s, c, a, r] of pools) {
      const o = { map: soft, color: c, transparent: true, opacity: a, blending: T.AdditiveBlending, depthWrite: false },
        e = r == "face" ? new T.Sprite(new T.SpriteMaterial(o)) : new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial(o));
      e.scale.setScalar(s);
      e.position.set(x, y, z);
      if (r != "face") e.rotation.set(...r);
      e.renderOrder = r == "face" ? 5 : 2;
      e.userData.own = true;
      e.userData.full = a;
      bld.add(e);
    }
    leds = new T.InstancedMesh(new T.BoxGeometry(0.018, 0.018, 0.006), new T.MeshBasicMaterial({ toneMapped: false }), 5 * 9 * 4);
    {
      const q = new T.Matrix4();
      for (let k = 0, n = 0; k < 5; k++)
        for (let j = 0; j < 9; j++)
          for (let v = 0; v < 4; v++) leds.setMatrixAt(n++, q.setPosition(0.95 + k * 0.88 + 0.12 + v * 0.05, FH + 0.24 + j * 0.21, 1.09));
    }
    leds.userData.own = true;
    bld.add(leds);
    const LC = ["#86e29b", "#7aa7ff", "#ffd070", "#2a2f38"].map((c) => new T.Color(c));
    blink = () => {
      for (let i = 0; i < 180; i++) if (Math.random() < 0.2) leds.setColorAt(i, LC[Math.random() < 0.45 ? 3 : (Math.random() * 3) | 0]);
      leds.instanceColor.needsUpdate = true;
    };
    for (let i = 0; i < 180; i++) leds.setColorAt(i, LC[i % 4]);

    gates = all().map((f) => {
      const two = [-1, 1].map((k) => {
        const g = new T.Group(),
          o = new T.Mesh(new T.BoxGeometry(0.6, 2.2, 0.025), leaf);
        const e = new T.Mesh(new T.BoxGeometry(0.03, 2.2, 0.04), M.steel);
        e.position.x = -k * 0.285;
        g.add(o, e);
        g.position.set(7.3 + k * 0.31, f * FH + 1.12, 2.4);
        bld.add(g);
        return g;
      });
      const l = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, 0.02, 20).rotateX(PI / 2), new T.MeshBasicMaterial({ toneMapped: false }));
      l.position.set(7.3, f * FH + 2.43, 2.465);
      l.userData.own = true;
      bld.add(l);
      return { two, l };
    });
    lamps();
    clock = -1; // the new lamps must hear how dark it is
  };
  say("Turning the lights on");
  await rest();
  raise();
  // Laptops: on the desk, under an arm on the way, or on the table in the meeting room
  const CODE = ["#9cd3ff", "#86e29b", "#f1e26a", "#d5d8de", "#ff9d7a"],
    glow = () => {
      const c = document.createElement("canvas");
      c.width = 128;
      c.height = 80;
      const x = c.getContext("2d");
      return { x, t: new T.CanvasTexture(c), from: Math.floor(Math.random() * 99) };
    },
    type = (o, on) => {
      const { x, t } = o.glow;
      x.fillStyle = on ? "#10151f" : "#191b20";
      x.fillRect(0, 0, 128, 80);
      for (let i = 0; i < 9 && on; i++) {
        const n = o.glow.from + i;
        x.fillStyle = CODE[(n * 7) % 5];
        x.fillRect(8 + ((n * 5) % 3) * 8, 6 + i * 8, i == 8 ? 12 + ((n * 37) % 40) : 22 + ((n * 53) % 74), 3.4);
      }
      if (on) o.glow.from++;
      t.needsUpdate = true;
    },
    shell = new T.MeshStandardMaterial({ color: "#b9bdc6", metalness: 0.75, roughness: 0.34 }),
    keys = new T.MeshStandardMaterial({ color: "#23262d", roughness: 0.7 }),
    dot = new T.MeshBasicMaterial({ color: "#ffffff", toneMapped: false }),
    parts = {
      base: new RoundedBoxGeometry(0.36, 0.016, 0.25, 2, 0.006),
      keys: new T.BoxGeometry(0.31, 0.003, 0.11),
      lid: new RoundedBoxGeometry(0.36, 0.228, 0.01, 2, 0.005),
      face: new T.PlaneGeometry(0.335, 0.203),
      dot: new T.CircleGeometry(0.016, 20),
      hit: new T.BoxGeometry(0.52, 0.42, 0.44),
    },
    laptop = () => {
      // stands at 0,0 and opens towards -z, where its owner sits
      const g = new T.Group(),
        hinge = new T.Group(),
        screen = glow(),
        put = (to, geometry, material, x, y, z) => {
          const m = new T.Mesh(geometry, material);
          m.position.set(x, y, z);
          to.add(m);
          return m;
        };
      put(g, parts.base, shell, 0, 0.008, 0);
      put(g, parts.keys, keys, 0, 0.0175, 0.035);
      hinge.position.set(0, 0.014, 0.122);
      g.add(hinge);
      put(hinge, parts.lid, shell, 0, 0.114, 0);
      const face = put(hinge, parts.face, new T.MeshBasicMaterial({ map: screen.t, toneMapped: false }), 0, 0.114, -0.0056);
      face.rotation.y = PI;
      put(hinge, parts.dot, dot, 0, 0.114, 0.0056);
      const hit = put(g, parts.hit, new T.MeshBasicMaterial({ visible: false }), 0, 0.16, 0);
      return { g, hinge, hit, face, glow: screen, open: { x: 1, v: 0 } };
    };
  // People
  const who = [],
    hire = () => {
      for (let i = who.length; i < people.length; i++) {
        const p = people[i];
        who.push(
          (() => {
            const h = new Person(looks[i]);
            const o = { h, x: { x: p.x, v: 0 }, z: { x: p.z, v: 0 }, r: { x: p.face || 0, v: 0 } };
            S.add(h.root);
            o.pc = laptop();
            type(o.pc, false);
            S.add(o.pc.g);
            const hit = new T.Mesh(new T.CapsuleGeometry(0.36, 0.85, 4, 8), new T.MeshBasicMaterial({ visible: false }));
            hit.position.y = 0.75;
            o.hit = hit;
            const g = new T.Group();
            g.add(hit);
            S.add(g);
            o.g = g;
            const sh = new T.Mesh(new T.PlaneGeometry(0.85, 0.85), M.shade);
            sh.rotation.x = -PI / 2;
            sh.position.y = 0.03;
            g.add(sh);
            return o;
          })(),
        );
      }
    };
  hire();
  const halo = new T.Mesh(
    new T.RingGeometry(0.4, 0.47, 48),
    new T.MeshBasicMaterial({ color: "#ffe2ac", transparent: true, opacity: 0.95, toneMapped: false, depthWrite: false }),
  );
  halo.rotation.x = -PI / 2;
  halo.renderOrder = 3;
  S.add(halo);

  // Camera: a spring on every value, so it always glides
  const base = { yaw: 0, pitch: 0.105, zoom: 1, tx: 9, tz: 2.7, ty: TOP / 2 + 0.1 },
    view = Object.fromEntries(Object.keys(base).map((k) => [k, { x: base[k], v: 0 }])),
    goal = { ...base };
  let sel = -1,
    follow = false,
    W = 0,
    H = 0,
    fit = 30,
    side = 0;
  const sideS = { x: 0, v: 0 };
  const corners = [],
    box = () => {
      corners.length = 0;
      const room = innerWidth < 700 ? 0.9 : 3; // on a wide screen some of the town shows at each side
      for (const x of [-room, 18 + room]) corners.push(new T.Vector3(x, 0, 8.6), new T.Vector3(x, 0, 0));
      for (const x of [5.5, 9]) corners.push(new T.Vector3(x, TOP + 5.9, 3.5));
      base.ty = TOP / 2 + 2.2;
    };
  box();
  const v3 = new T.Vector3();
  const aim = (d, yaw, pitch, x, y, z) => {
    cam.position.set(x + Math.sin(yaw) * Math.cos(pitch) * d, y + Math.sin(pitch) * d, z + Math.cos(yaw) * Math.cos(pitch) * d);
    cam.lookAt(x, y, z);
    cam.updateMatrixWorld();
  };
  const size = () => {
    const w = stage.clientWidth,
      h = stage.clientHeight;
    if (!w) return;
    W = w;
    H = h;
    gl.setPixelRatio(ratio);
    gl.setSize(w, h, false);
    cam.aspect = w / h;
    cam.clearViewOffset();
    cam.updateProjectionMatrix();
    let lo = 8,
      hi = 330;
    for (let i = 0; i < 26; i++) {
      const d = (lo + hi) / 2;
      aim(d, base.yaw, base.pitch, base.tx, base.ty, base.tz);
      let ok = true;
      for (const c of corners) {
        v3.copy(c).project(cam);
        if (Math.abs(v3.x) > 0.97 * (1 - side / W) || Math.abs(v3.y) > 0.95) ok = false;
      }
      ok ? (hi = d) : (lo = d);
    }
    fit = hi;
  };
  const clampG = () => {
    goal.yaw = Math.max(-0.75, Math.min(0.75, goal.yaw));
    goal.pitch = Math.max(0.02, Math.min(0.8, goal.pitch));
    goal.zoom = Math.max(0.55, Math.min(fit / 9, goal.zoom));
  };
  const whole = () => {
    follow = false;
    Object.assign(goal, base);
    wake();
  };
  let dirty = true;
  const wake = () => {
    dirty = true;
  };
  // Pointer: drag to turn, pinch or the buttons to zoom, click a person to select
  const pts = new Map();
  let moved = 0,
    pinch = 0;
  const ray = new T.Raycaster(),
    ndc = new T.Vector2(),
    laptopAt = () => {
      const seen = who.map((o) => o.pc.hit).filter((x) => x.parent.visible);
      const [first] = ray.intersectObjects(seen);
      return first ? who.findIndex((o) => o.pc.hit === first.object) : -1;
    },
    hitAt = (e) => {
      const b = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, -(((e.clientY - b.top) / b.height) * 2 - 1));
      ray.setFromCamera(ndc, cam);
      const hits = who.map((o) => o.hit);
      return hits.indexOf(ray.intersectObjects(hits)[0]?.object);
    };
  canvas.addEventListener("pointerdown", (e) => {
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    moved = 0;
    if (e.pointerType == "mouse") canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId);
    if (!p) {
      if (e.pointerType == "mouse") canvas.style.cursor = hitAt(e) >= 0 || laptopAt() >= 0 ? "pointer" : "grab";
      return;
    }
    const dx = e.clientX - p[0],
      dy = e.clientY - p[1];
    p[0] = e.clientX;
    p[1] = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size == 2) {
      const [a, b] = [...pts.values()],
        d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) goal.zoom *= d / pinch;
      pinch = d;
    } else if (moved > 4) {
      goal.yaw -= dx * 0.0045;
      if (e.pointerType == "mouse") goal.pitch += dy * 0.0035;
      canvas.style.cursor = "grabbing";
    }
    clampG();
    wake();
  });
  const up = (e) => {
    if (pts.delete(e.pointerId) && e.type == "pointerup" && moved < 6) {
      const i = hitAt(e),
        pc = laptopAt(); // from the same ray; it lies in front of its owner
      if (pc >= 0) onLaptop(pc);
      else if (i >= 0) onPick(i);
    }
    if (pts.size < 2) pinch = 0;
    canvas.style.cursor = "grab";
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      goal.zoom *= Math.exp(-e.deltaY * 0.01);
      clampG();
      wake();
    },
    { passive: false },
  );
  new ResizeObserver(() => {
    size();
    wake();
  }).observe(stage);
  size();
  const pose = (p) =>
    p.moving
      ? p.carry
        ? "carry"
        : "walk"
      : { desk: p.agent.state === "working" ? "type" : "talk", wait: "wait", meet: p.say ? "talk" : "type", sofa: "sofa", coffee: "sip", printer: "reach", server: "reach", terrace: "sip" }[p.kind] || "stand";
  let t = 0,
    tb = 0,
    slow = 0,
    frames = 0;
  const draw = (dt) => {
    t += dt;
    const snap = calm;
    daylight();
    if (!snap) town.tick(t);
    people.forEach((p, i) => {
      const o = who[i],
        k = [0.32, 0];
      if (snap) {
        o.x.x = p.x;
        o.z.x = p.z;
        o.r.x = p.face;
        o.x.v = o.z.v = 0;
      } else {
        advance(o.x, p.x, dt, k);
        advance(o.z, p.z, dt, k);
      }
      const sp = Math.hypot(o.x.v, o.z.v);
      let f = sp > 0.25 && p.moving ? Math.atan2(o.x.v, o.z.v) : p.face;
      f = o.r.x + Math.atan2(Math.sin(f - o.r.x), Math.cos(f - o.r.x));
      if (!snap) advance(o.r, f, dt, [0.5, 0]);
      const seated = !p.moving && ["desk", "wait", "meet", "sofa"].includes(p.kind),
        L = looks[i];
      o.h.root.position.set(o.x.x, p.y, o.z.x);
      o.h.root.rotation.y = o.r.x;
      o.g.position.set(o.x.x, p.y, o.z.x);
      o.h.show(
        (p.kind == "coffee" || p.kind == "terrace") && !p.moving
          ? "Mug"
          : p.carry
            ? "Paper"
            : seated || p.kind == "printer" || p.kind == "server"
              ? ""
              : L.tool,
      );
      o.h.update(pose(p), snap ? 0 : sp, dt, t, !!p.say && !snap, snap);
      // the laptop: under the arm on the way, otherwise in front of the seat it belongs to
      const c = o.pc,
        seat = p.kind == "meet" ? p.goal : plan.desk(p.office),
        busy = p.agent.state == "working" && seated && !p.moving;
      if (p.bag) {
        const k = o.r.x;
        c.g.position.set(o.x.x + Math.cos(k) * 0.27, p.y + 0.62, o.z.x - Math.sin(k) * 0.27);
        c.g.rotation.set(0, k + PI / 2, PI / 2 - 0.1, "YXZ");
      } else {
        const far = p.kind == "meet" ? 0.63 : 0.57;
        c.g.position.set(seat.x + Math.sin(seat.face) * far, seat.f * FH + 0.768, seat.z + Math.cos(seat.face) * far);
        c.g.rotation.set(0, seat.face, 0);
      }
      const wide = p.bag || (!seated && p.agent.state != "working") ? 0 : 1;
      if (snap) c.open.x = wide;
      else advance(c.open, wide, dt, [0.5, 0]);
      c.hinge.rotation.x = -PI / 2 + Math.min(1.05, c.open.x) * (PI / 2 + 0.3);
      if (c.busy !== busy) {
        c.busy = busy;
        type(c, busy);
      }
    });
    const a = sel >= 0 ? who[sel] : null;
    halo.visible = !!a;
    if (a) {
      halo.position.set(a.x.x, a.g.position.y + 0.035, a.z.x);
      halo.scale.setScalar(1 + (snap ? 0 : Math.sin(t * 2.4) * 0.04));
    }
    if (follow && a) {
      goal.tx = a.x.x;
      goal.tz = a.z.x;
      goal.ty = a.g.position.y + 1.15;
    }
    for (const k in view)
      if (snap) view[k].x = goal[k];
      else advance(view[k], goal[k], dt, follow && k[0] == "t" ? TOKENS.drift : TOKENS.camera);
    if (snap) sideS.x = side;
    else advance(sideS, side, dt, TOKENS.drift);
    cab.position.y = lift.y;
    {
      const a = lift.y + 2.35,
        b = TOP;
      rope.scale.y = Math.max(0.01, b - a);
      rope.position.set(7.3, (a + b) / 2, 1.5);
    }
    gates.forEach((g, f) => {
      const d = lift.f == f ? lift.door * 0.56 : 0;
      g.two[0].position.x = 6.99 - d;
      g.two[1].position.x = 7.61 + d;
      g.l.material.color.copy(Math.round(lift.y / FH) == f ? ON : OFFC);
    });
    if (t - tb > 0.16) {
      tb = t;
      if (!snap) blink();
      if (!snap)
        who.forEach((o, i) => {
          if (o.pc.busy && (i + Math.floor(t * 6)) % 4 == 0) type(o.pc, true);
        });
    }
    const pr = people.some((p) => p.kind == "printer" && !p.moving);
    sheet.visible = pr;
    if (pr) sheet.position.z = 0.72 + ((t * 0.45) % 1) * 0.26;
    aim(fit / view.zoom.x, view.yaw.x, view.pitch.x, view.tx.x, view.ty.x, view.tz.x);
    const sx = sideS.x;
    if (Math.abs(sx) > 1) cam.setViewOffset(W, H, sx / 2, 0, W, H);
    else cam.clearViewOffset();
    gl.render(S, cam);
  };
  // Portraits for the list and the profile
  const PS = new T.Scene();
  PS.environment = S.environment;
  PS.environmentIntensity = 0.6;
  const pl = new T.DirectionalLight("#ffe2bd", 2.6);
  pl.position.set(-1.5, 2.4, 2.6);
  PS.add(pl, new T.HemisphereLight("#bccaf0", "#7a5640", 1.1));
  const pc = new T.PerspectiveCamera(24, 1, 0.1, 20),
    rt = new T.WebGLRenderTarget(320, 320, { samples: 4, colorSpace: T.SRGBColorSpace });
  const portrait = (i, c, full) => {
    const h = new Person(looks[i]);
    h.update("stand", 0, 0, 1.2, false, true);
    h.show(full ? looks[i].tool : "");
    h.head.rotation.set(0, 0, 0);
    h.root.rotation.y = full ? 0.35 : 0.28;
    PS.add(h.root);
    const y = full ? 0.78 : 1.2;
    pc.position.set(0, y + (full ? 0.25 : 0.05), full ? 4.2 : 1.95);
    pc.lookAt(0, y, 0);
    const s = [gl.getPixelRatio(), W, H];
    gl.setPixelRatio(1);
    gl.setSize(320, 320, false);
    gl.render(PS, pc);
    const x = c.getContext("2d");
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(canvas, 0, 0, c.width, c.height);
    PS.remove(h.root);
    h.root.traverse((o) => o.geometry?.dispose());
    gl.setPixelRatio(s[0]);
    if (s[1]) gl.setSize(s[1], s[2], false);
    wake();
  };
  const mv = new T.Vector3();
  // More people: new faces, and a taller building when the plan has more floors
  const grow = () => {
    hire();
    if (plan.floors != NF) {
      raise();
      box();
      const was = fit,
        z = view.zoom.x;
      if (W) {
        size();
        view.zoom.x = (z * fit) / was;
        goal.zoom *= follow ? fit / was : 1;
        if (!follow) Object.assign(goal, base);
      }
    }
    wake();
  };
  // Somebody left: `people` and `looks` have lost the same index already
  const leave = (i) => {
    const [o] = who.splice(i, 1);
    S.remove(o.h.root, o.g, o.pc.g);
    for (const root of [o.h.root, o.g]) root.traverse((x) => x.geometry?.dispose());
    o.hit.material.dispose();
    o.pc.hit.material.dispose();
    o.pc.face.material.dispose();
    o.pc.glow.t.dispose();
    if (sel === i) sel = -1;
    else if (sel > i) sel--;
    if (sel < 0) follow = false;
    wake();
  };
  const api = {
    wake,
    whole,
    grow,
    leave,
    floor(f) {
      follow = false;
      Object.assign(goal, {
        tx: 9,
        tz: 2.7,
        ty: f * FH + 1.55,
        yaw: 0,
        pitch: 0.06,
        zoom: Math.max(1, fit / (9.6 / (Math.tan((PI * 13) / 180) * cam.aspect * (1 - side / W)) + 2.7)),
      });
      wake();
    },
    perMetre() {
      const a = api.spot(0, 3, 5.4)[0],
        b = api.spot(3, 3, 5.4)[0];
      return Math.abs(b - a) / 3;
    },
    portrait,
    rebuild(i) {
      who[i].h.build(looks[i]);
      wake();
    },
    select(i, go) {
      sel = i;
      if (go) {
        follow = true;
        goal.zoom = fit / (W < 700 ? 20 : 22);
        goal.pitch = 0.1;
        goal.yaw = Math.max(-0.3, Math.min(0.3, goal.yaw));
      }
      wake();
    },
    zoom(k) {
      goal.zoom *= k;
      clampG();
      wake();
    },
    panel(px) {
      if (px != side) {
        side = px;
        size();
        wake();
      }
    },
    at(i) {
      const p = people[i],
        o = who[i],
        s = o.h.pose.y.x;
      mv.set(o.x.x, p.y + s + 1.08, o.z.x).project(cam);
      return [((mv.x + 1) / 2) * W, ((1 - mv.y) / 2) * H];
    },
    spot(x, y, z) {
      mv.set(x, y, z).project(cam);
      return [((mv.x + 1) / 2) * W, ((1 - mv.y) / 2) * H];
    },
    zoomed: () => view.zoom.x,
    following: () => follow,
    // one frame. Returns true if something was drawn
    tick(dt) {
      if (!W || (calm && !daylight() && !dirty)) return false;
      dirty = false;
      if (dt > 0.001) {
        frames++;
        slow += dt;
        if (frames == 45) {
          const f = slow / 45;
          if (f > 0.027 && ratio > 0.8) {
            ratio = Math.max(0.8, ratio * 0.82);
            gl.setPixelRatio(ratio);
            gl.setSize(W, H, false);
          }
          frames = slow = 0;
        }
      }
      draw(Math.min(dt, 0.05));
      return true;
    },
    shot(c) {
      const o = [W, H, follow, side];
      if (W) return;
      const x = c.getContext("2d");
      gl.setPixelRatio(1);
      gl.setSize(c.width, c.height, false);
      cam.clearViewOffset();
      cam.aspect = c.width / c.height;
      cam.updateProjectionMatrix();
      W = c.width;
      H = c.height;
      for (const k in view) {
        view[k].x = base[k];
        view[k].v = 0;
      }
      const f = fit;
      fit =
        (c.fitFor == NF && c.fit) ||
        ((c.fitFor = NF),
        (c.fit = (() => {
          let lo = 8,
            hi = 330;
          for (let i = 0; i < 26; i++) {
            const d = (lo + hi) / 2;
            aim(d, base.yaw, base.pitch, base.tx, base.ty, base.tz);
            let ok = true;
            for (const q of corners) {
              v3.copy(q).project(cam);
              if (Math.abs(v3.x) > 0.98 || Math.abs(v3.y) > 0.92) ok = false;
            }
            ok ? (hi = d) : (lo = d);
          }
          return hi;
        })()));
      const g2 = { ...goal };
      Object.assign(goal, base, {});
      const fo = follow;
      follow = false;
      const sd = side;
      sideS.x = 0;
      side = 0;
      draw(c.dt || 0.05);
      x.clearRect(0, 0, c.width, c.height);
      x.drawImage(canvas, 0, 0);
      fit = f;
      follow = fo;
      side = sd;
      Object.assign(goal, g2);
      W = 0;
      H = 0;
    },
    resize() {
      size();
      wake();
    },
    info: () => ({ calls: gl.info.render.calls, tris: gl.info.render.triangles, ratio }),
    dbg: { goal, cam },
  };
  return api;
}
