// The little world around the office: a town on rolling ground, with the real time of day and the season.
// Everything is drawn here from simple shapes, nothing is a picture from somebody else. The office stands at x 0 to 18, z 0 to 5.4.
import * as T from "../vendor/three.js";
import { mergeGeometries } from "../vendor/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "../vendor/RoundedBoxGeometry.js";
import { paintGeo, place } from "./people.js";

const PI = Math.PI,
  smooth = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

export const seasonOf = (month) => ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"][month];

// How dark and how golden it is at an hour of the day, both 0 to 1
export function lightAt(hour) {
  const up = smooth(5.6, 7.4, hour),
    down = smooth(17.4, 19.4, hour),
    bell = (at, wide) => Math.max(0, 1 - Math.abs(hour - at) / wide);
  return { night: 1 - up + down, gold: Math.max(smooth(0, 1, bell(6.7, 1.5)), smooth(0, 1, bell(17.9, 1.9))) };
}

const SEASONS = {
  spring: { grass: "#8fce6a", grass2: "#7fc25f", cliff: "#b98f66", leaf: ["#7fc863", "#6dbb5a", "#f6b3c9", "#f9c7d6", "#8fd070"], fall: "#ffc4d6", fast: 0.5 },
  summer: { grass: "#74c05a", grass2: "#66b352", cliff: "#b1865e", leaf: ["#56ad55", "#4aa050", "#67b85c", "#3f9449"], fall: null },
  autumn: { grass: "#a9b65a", grass2: "#9ca94f", cliff: "#ab7d55", leaf: ["#e0893a", "#d3632f", "#e8b040", "#b9a043"], fall: "#e8913d", fast: 0.7 },
  winter: { grass: "#eef4fb", grass2: "#dfe9f6", cliff: "#a98f80", leaf: ["#5f9d72", "#549069", "#6aa87c"], fall: "#ffffff", fast: 1, snow: true },
};
const FLOWERS = ["#ff6b6b", "#ffd24a", "#ffffff", "#ff9ecb", "#ff9a3d", "#8f8bff"];

// Every part of the world sinks a little with its distance, as if it lay on a big log, and gets hazy.
const bendInto = (shared) => (shader) => {
  Object.assign(shader.uniforms, shared);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying float vFar;")
    .replace(
      "#include <project_vertex>",
      `vec4 mvPosition = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
      #endif
      vec4 onEarth = modelMatrix * mvPosition;
      float away = max(0.0, distance(onEarth.xz, vec2(9.0, 0.0)) - 26.0);
      onEarth.y -= 0.0009 * away * away;
      vFar = smoothstep(18.0, 190.0, away) * 0.86;
      mvPosition = viewMatrix * onEarth;
      gl_Position = projectionMatrix * mvPosition;`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\nvarying float vFar;\nuniform vec3 uHaze;\nuniform vec3 uGlass;\nuniform float uNight;")
    .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, vFar);");
};

export function makeWorld({ small, month }) {
  const season = SEASONS[seasonOf(month)],
    group = new T.Group(),
    shared = { uHaze: { value: new T.Color() }, uGlass: { value: new T.Color("#bfe6f5") }, uNight: { value: 0 } },
    bend = bendInto(shared);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    pick = (a) => a[(rnd() * a.length) | 0];
  const earthly = (m, more) => {
    m.onBeforeCompile = (s) => {
      bend(s);
      more?.(s);
    };
    m.customProgramCacheKey = () => (more ? "window" : "earth");
    return m;
  };

  // ---- materials ----

  // Grass with small triangles in it; snow with small dots
  const turf = (() => {
    const c = document.createElement("canvas"),
      x = c.getContext("2d");
    c.width = c.height = 256;
    x.fillStyle = season.grass;
    x.fillRect(0, 0, 256, 256);
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 8; i++) {
        const a = i * 32 + (j % 2) * 16 + 8,
          b = j * 32 + 8;
        x.fillStyle = (i + j) % 3 ? season.grass2 : "#ffffff38";
        x.beginPath();
        if (season.snow) x.arc(a, b, 4, 0, 7);
        else {
          x.moveTo(a, b - 7);
          x.lineTo(a + 8, b + 6);
          x.lineTo(a - 8, b + 6);
        }
        x.fill();
      }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  })();
  const waves = (() => {
    const c = document.createElement("canvas"),
      x = c.getContext("2d");
    c.width = c.height = 128;
    x.fillStyle = "#62c6dd";
    x.fillRect(0, 0, 128, 128);
    x.strokeStyle = "#ffffff8c";
    x.lineWidth = 3;
    x.lineCap = "round";
    for (const [a, b, w] of [[14, 20, 26], [78, 44, 30], [30, 78, 22], [92, 104, 20]]) {
      x.beginPath();
      x.moveTo(a, b);
      x.quadraticCurveTo(a + w / 2, b - 8, a + w, b);
      x.stroke();
    }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.colorSpace = T.SRGBColorSpace;
    return t;
  })();
  const shadow = (() => {
    const c = document.createElement("canvas"),
      x = c.getContext("2d");
    c.width = c.height = 64;
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "#000");
    g.addColorStop(0.6, "#0009");
    g.addColorStop(1, "#0000");
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    return new T.CanvasTexture(c);
  })();
  const M = {
    grass: earthly(new T.MeshLambertMaterial({ map: turf, color: season.snow ? new T.Color(1.32, 1.34, 1.36) : "#ffffff" })),
    thing: earthly(new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide })),
    tree: earthly(new T.MeshLambertMaterial({ vertexColors: true })),
    water: earthly(new T.MeshLambertMaterial({ map: waves })),
    cloud: earthly(new T.MeshLambertMaterial({ color: "#ffffff", emissive: "#ffffff", emissiveIntensity: 0.35 })),
    // A window is the colour of the sky by day, and has its own colour when it is dark
    pane: earthly(new T.MeshBasicMaterial({ vertexColors: true }), (s) => {
      s.fragmentShader = s.fragmentShader.replace("#include <color_fragment>", "diffuseColor.rgb = mix(uGlass, vColor, uNight);");
    }),
    shade: earthly(new T.MeshBasicMaterial({ map: shadow, color: 0, transparent: true, opacity: 0.26, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 })),
  };

  // ---- a small kit ----

  const bins = new Map();
  let F = null;
  const at = (x, y, z, turn, draw) => {
    const was = F;
    F = new T.Matrix4().makeRotationY(turn).setPosition(x, y, z);
    if (was) F.premultiply(was);
    draw();
    F = was;
  };
  const add = (bin, g, p, r, color, s) => {
    place(g, p, r || undefined, s);
    g = bin === "shade" || bin === "grass" || bin === "water" ? (g.index ? g.toNonIndexed() : g) : paintGeo(g, color);
    if (F) g.applyMatrix4(F);
    if (!bins.has(bin)) bins.set(bin, []);
    bins.get(bin).push(g);
  };
  const box = (x, y, z, w, h, d, c, r = 0.08, rot) => add("thing", r ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.1, h / 2.1, d / 2.1)) : new T.BoxGeometry(w, h, d), [x, y, z], rot, c),
    rod = (x, y, z, a, b, h, c, rot, n = 12) => add("thing", new T.CylinderGeometry(a, b, h, n), [x, y, z], rot, c),
    orb = (x, y, z, r, c, s) => add("thing", new T.SphereGeometry(r, 14, 10), [x, y, z], 0, c, s),
    shade = (x, z, w, d, y = 0.03) => add("shade", new T.PlaneGeometry(w, d), [x, y, z], [-PI / 2, 0, 0]),
    LIT = ["#ffd98a", "#ffe3a6", "#ffc766", "#fff0c4"],
    pane = (x, y, z, w, h, turn = 0, dark = 0.3) => add("pane", new T.PlaneGeometry(w, h), [x, y, z], [0, turn, 0], rnd() < dark ? "#33406b" : pick(LIT)),
    cap = (c) => (season.snow ? "#f7fbff" : c);

  // ---- the ground: flat land in front, two cliffs behind, hills at the end ----

  const C1 = (x) => -21 + Math.sin(x * 0.09) * 2.6 + Math.sin(x * 0.23 + 1) * 1.1,
    C2 = (x) => -43 + Math.sin(x * 0.07 + 2) * 3.4 + Math.sin(x * 0.19) * 1.2,
    STEP = 3.4;
  const level = (x, z) => (z > C1(x) ? 0 : z > C2(x) ? STEP : STEP * 2);
  // A strip of land between two lines over the whole width
  const strip = (from, to, y0, y1, rows, bin, color, X0 = -170, X1 = 188, step = 2.5) => {
    const pos = [],
      uv = [],
      idx = [],
      n = Math.round((X1 - X0) / step);
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= n; i++) {
        const x = X0 + ((X1 - X0) * i) / n,
          k = j / rows,
          z = from(x) + (to(x) - from(x)) * k;
        pos.push(x, y0 + (y1 - y0) * k, z);
        uv.push(x / 5, z / 5);
        if (i < n && j < rows) {
          const a = j * (n + 1) + i;
          idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
        }
      }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    add(bin, g, [0, 0, 0], 0, color);
  };
  const Z = (z) => () => z;
  strip(C1, Z(120), 0, 0, 30, "grass");
  strip(C2, C1, STEP, STEP, 8, "grass");
  strip(Z(-190), C2, STEP * 2, STEP * 2, 24, "grass");
  for (const [c, y] of [[C1, 0], [C2, STEP]]) {
    strip(c, (x) => c(x) + 0.5, y + STEP - 0.5, y, 1, "thing", season.cliff);
    strip(c, (x) => c(x) + 0.32, y + STEP + 0.02, y + STEP - 0.42, 1, "thing", season.grass2);
    for (let x = -120; x < 138; x += 1.7 + rnd() * 2.4) orb(x, y + 0.12 + rnd() * STEP * 0.6, c(x) + 0.5, 0.3 + rnd() * 0.35, pick(["#a07a58", "#c49d76", "#96704f"]), [1.3, 0.8, 0.4]);
  }

  // The street in front of the office, of flat stones, with a path to the town behind it
  const sand = season.snow ? "#d9d2cf" : "#ecd7a4",
    stones = season.snow ? ["#c3bfc4", "#cfcacd", "#b8b5bc"] : ["#d8b98a", "#cfae80", "#e2c698"];
  strip(Z(5.6), Z(9.2), 0.015, 0.015, 3, "thing", sand, -120, 138);
  for (let x = -60; x < 78; x += 1.15)
    for (let k = 0; k < 3; k++) box(x + (k % 2) * 0.55 + rnd() * 0.1, 0.03, 6.25 + k * 1.15, 0.98, 0.05, 0.98, pick(stones), 0);
  box(9, 0.01, 2.7, 18.9, 0.1, 6.6, "#e8d6b8", 0.04);

  // The river: down two waterfalls, and under the street
  const river = (z) => 30 + Math.sin(z * 0.11) * 2.2;
  const water = (x0, y0, z0, x1, y1, z1, w, n) => {
    for (const [ww, lift, bin, c] of [[w + 1, 0, "thing", season.snow ? "#cfdbe8" : "#dcc590"], [w, 0.03, "water"]]) {
      const pos = [], uv = [], idx = [];
      for (let i = 0; i <= n; i++) {
        const k = i / n,
          z = z0 + (z1 - z0) * k,
          x = x0 === null ? river(z) : x0 + (x1 - x0) * k,
          y = y0 + (y1 - y0) * k;
        pos.push(x - ww / 2, y + lift + 0.02, z + (y0 === y1 ? 0 : lift), x + ww / 2, y + lift + 0.02, z + (y0 === y1 ? 0 : lift));
        const run = y0 === y1 ? z : z - y;
        uv.push(0, -run / 5, w / 5, -run / 5);
        if (i < n) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
      }
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
      g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      add(bin, g, [0, 0, 0], 0, c);
    }
  };
  {
    const a = C1(31) + 0.62,
      b = C2(30) + 0.62;
    water(null, 0, a, null, 0, 90, 4.6, 46);
    water(null, STEP, b, null, STEP, a - 0.6, 4.2, 12);
    water(null, STEP * 2, -66, null, STEP * 2, b - 0.6, 3.8, 10);
    water(river(a), STEP + 0.03, a - 0.02, river(a), 0, a + 0.35, 4.2, 2);
    water(river(b), STEP * 2 + 0.03, b - 0.02, river(b), STEP, b + 0.35, 3.8, 2);
    for (const [z, y] of [[a + 0.5, 0], [b + 0.5, STEP]]) for (let k = 0; k < 9; k++) orb(river(z) - 1.9 + k * 0.48, y + 0.1, z + 0.2 + (k % 2) * 0.3, 0.34 + rnd() * 0.16, "#f4fdff", [1, 0.7, 1]);
    // the bridge
    const x = river(7.4);
    for (let k = 0; k < 15; k++) {
      const t = k / 14,
        h = Math.sin(t * PI) * 0.75;
      box(x - 3.5 + t * 7, 0.1 + h, 7.4, 0.52, 0.14, 3.6, k % 2 ? "#c98d5c" : "#bb7f50", 0.04, [0, 0, Math.cos(t * PI) * 0.32]);
      if (k % 2 === 0) for (const z of [5.7, 9.1]) rod(x - 3.5 + t * 7, 0.6 + h, z, 0.08, 0.09, 1, "#a86c42");
      if (k < 14) for (const z of [5.7, 9.1]) box(x - 3.25 + t * 7, 1.05 + Math.sin((t + 0.035) * PI) * 0.75, z, 0.56, 0.12, 0.12, "#d59c69", 0.04, [0, 0, Math.cos((t + 0.035) * PI) * 0.32]);
    }
  }

  // ---- houses and shops ----

  const gable = (w, h, d) => {
    const s = new T.Shape();
    s.moveTo(-w / 2, 0);
    s.lineTo(w / 2, 0);
    s.lineTo(0, h);
    s.closePath();
    return new T.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2);
  };
  const smokes = [];
  // A house with its door to the front. `shop` gives it a big window, a striped awning and a sign
  const house = (x, z, { w = 5, h = 3, d = 4.4, wall = "#fff1d8", roof = "#e8734f", trim = "#ffffff", turn = 0, shop = null, smoke = false } = {}) => {
    const y = level(x, z);
    at(x, y, z, turn, () => {
      const wood = "#b47b4e";
      shade(0, 0.3, w * 1.5, d * 1.5);
      box(0, 0.2, 0, w + 0.25, 0.4, d + 0.25, "#c9b59a", 0.06);
      box(0, h / 2 + 0.2, 0, w, h, d, wall, 0.16);
      for (const s of [-1, 1]) box((s * w) / 2, h / 2 + 0.2, d / 2, 0.22, h, 0.22, trim, 0.05);
      // the roof: two thick slabs with rows of round tiles, over a gable
      const up = Math.min(2.4, d * 0.5),
        slope = Math.atan2(up, d / 2 + 0.45),
        L = Math.hypot(up, d / 2 + 0.45);
      add("thing", gable(d, up - 0.1, w - 0.3), [0, h + 0.2, 0], [0, PI / 2, 0], wall);
      for (const s of [-1, 1]) {
        const mid = [0, h + 0.2 + up / 2, (s * (d / 2 + 0.45)) / 2];
        box(...mid, w + 0.9, 0.2, L + 0.1, cap(roof), 0.08, [s * slope, 0, 0]);
        if (s > 0 && !season.snow)
          for (let j = 0; j < 4; j++)
            for (let i = 0; i < Math.round(w * 1.7); i++) {
              const t = (j + 0.6) / 4,
                n = Math.round(w * 1.7);
              add("thing", new T.CylinderGeometry(0.34, 0.34, 0.1, 10), [-(w + 0.8) / 2 + ((i + (j % 2 ? 0.75 : 0.3)) * (w + 0.8)) / n, h + 0.24 + up * (1 - t) + 0.1, t * (d / 2 + 0.45) + 0.06], [slope + 0.06, 0, 0], (i + j) % 3 ? roof : new T.Color(roof).multiplyScalar(0.9), [1, 1, 0.9]);
            }
      }
      rod(0, h + 0.28 + up, 0, 0.16, 0.16, w + 0.95, cap(roof), [0, 0, PI / 2], 10);
      if (smoke) {
        box(w * 0.28, h + up + 0.3, -d * 0.12, 0.6, 1.5, 0.6, "#c98667", 0.06);
        box(w * 0.28, h + up + 1.06, -d * 0.12, 0.76, 0.16, 0.76, cap("#a8674c"), 0.05);
        smokes.push([x + w * 0.28 * Math.cos(turn), y + h + up + 1.3, z - w * 0.28 * Math.sin(turn) - d * 0.12]);
      }
      const f = d / 2;
      const win = (a, b, ww = 0.95, hh = 1) => {
        box(a, b, f + 0.02, ww + 0.22, hh + 0.22, 0.1, trim, 0.05);
        pane(a, b, f + 0.08, ww, hh, 0, 0.12);
        box(a, b, f + 0.09, 0.06, hh, 0.03, trim, 0);
        box(a, b, f + 0.09, ww, 0.06, 0.03, trim, 0);
      };
      const door = (a) => {
        box(a, 0.95, f + 0.03, 1.12, 1.6, 0.12, wood, 0.08);
        rod(a, 1.72, f + 0.03, 0.56, 0.56, 0.12, wood, [PI / 2, 0, 0], 20);
        rod(a, 1.72, f + 0.1, 0.26, 0.26, 0.02, "#ffe9a8", [PI / 2, 0, 0], 16);
        orb(a + 0.36, 1.05, f + 0.14, 0.06, "#ffd86b");
        box(a, 0.12, f + 0.5, 1.4, 0.2, 0.8, "#d9c6a8", 0.06);
      };
      if (shop) {
        door(w * 0.3);
        box(-w * 0.16, 1.45, f + 0.03, w * 0.56, 1.7, 0.1, trim, 0.06);
        pane(-w * 0.16, 1.45, f + 0.09, w * 0.56 - 0.24, 1.46, 0, 0);
        for (let i = 0; i < 4; i++) orb(-w * 0.34 + i * w * 0.12, 0.92, f + 0.14, 0.19, pick(FLOWERS));
        const n = Math.round(w / 0.5);
        for (let i = 0; i < n; i++) {
          const a = -w / 2 + ((i + 0.5) * w) / n,
            c = i % 2 ? "#fffaf0" : shop.awning;
          box(a, 2.66, f + 0.5, w / n, 0.08, 1.15, c, 0.02, [0.42, 0, 0]);
          rod(a, 2.43, f + 1.0, w / n / 2, w / n / 2, 0.06, c, [PI / 2, 0, 0], 14);
        }
        box(0, h + 0.95, f + 0.62, w * 0.5, 1.05, 0.16, "#c98d5c", 0.14);
        box(0, h + 0.95, f + 0.69, w * 0.5 - 0.22, 0.83, 0.1, "#fff6df", 0.1);
        shop.draw(0, h + 0.95, f + 0.8);
      } else {
        door(0);
        win(-w * 0.32, 1.65);
        win(w * 0.32, 1.65);
        // a letterbox and a bush at each side
        rod(w * 0.5 + 0.5, 0.45, f + 1.1, 0.06, 0.06, 0.9, wood);
        box(w * 0.5 + 0.5, 1, f + 1.1, 0.42, 0.34, 0.55, "#ff7f6b", 0.14);
        for (const s of [-1, 1]) orb(s * w * 0.36, 0.45, f + 0.5, 0.5, cap(season.leaf[0]), [1.25, 0.85, 0.8]);
      }
    });
  };
  const leafSign = (x, y, z) => {
      orb(x - 0.13, y, z, 0.2, "#5fb763", [1.2, 0.7, 0.3]);
      orb(x + 0.16, y + 0.05, z, 0.16, "#7ccc6c", [1.2, 0.7, 0.3]);
    },
    breadSign = (x, y, z) => {
      for (let k = -1; k < 2; k++) orb(x + k * 0.2, y, z, 0.17, "#e0a055", [1, 0.95, 0.35]);
    },
    noteSign = (x, y, z) => {
      for (const k of [-0.16, 0.16]) orb(x + k, y - 0.13, z, 0.1, "#5b6fd0", [1.1, 0.9, 0.4]);
      box(x + 0.085, y + 0.2, z, 0.4, 0.07, 0.04, "#5b6fd0", 0);
      for (const k of [-0.08, 0.25]) box(x + k, y + 0.03, z, 0.045, 0.36, 0.04, "#5b6fd0", 0);
    };
  house(-8.6, -2.6, { w: 6.4, h: 3.5, d: 4.6, wall: "#ffeccb", roof: "#4fae9b", shop: { awning: "#4fb9a5", draw: leafSign } });
  house(25, -2.2, { w: 5.6, h: 3.3, d: 4.6, wall: "#ffdcd2", roof: "#f0935a", smoke: true, shop: { awning: "#f58f6f", draw: breadSign } });
  house(-18.5, -3.2, { w: 6, h: 3.3, d: 4.6, wall: "#dfe8ff", roof: "#6f83d8", shop: { awning: "#7f93e6", draw: noteSign } });
  const WALL = ["#fff1d8", "#ffe2dc", "#e4f1ff", "#eaf6d8", "#fdf0b8", "#efe4ff"],
    ROOF = ["#e8734f", "#4f9fd0", "#58b283", "#f0b243", "#b57ad0", "#e96d8c"];
  for (const [x, z, k] of [[40, -2.6, 1], [50, -3, 5], [-29, -2.6, 3], [-40, -3, 0], [-5, -14.5, 1], [22.5, -14, 2], [40, -13, 4], [-20, -14, 5], [-33, -13.5, 2],
    [-10, -31, 0], [-1.5, -33, 3], [8, -30.5, 4], [17.5, -33, 1], [25, -30, 5], [39, -32, 0], [-22, -32, 2], [-36, -31, 4], [52, -31, 3],
    [-16, -55, 1], [-4, -57, 4], [13, -56, 2], [22, -58, 3], [40, -56, 0], [-30, -57, 5]])
    house(x, z, { w: 4.6 + rnd(), h: 2.7 + rnd() * 0.5, wall: WALL[k], roof: ROOF[(k * 5 + 2) % 6], turn: (rnd() - 0.5) * 0.3, smoke: rnd() > 0.55 });

  // ---- the city at the back: soft towers in pastel colours ----

  const tower = (x, z, w, h, d, c, top) => {
    const y = STEP * 2;
    box(x, y + h / 2, z, w, h, d, c, 0.5);
    box(x, y + 1, z, w + 0.8, 2, d + 0.8, "#fff6e6", 0.3);
    const nx = Math.max(2, Math.round(w / 1.7)),
      ny = Math.round((h - 3) / 2.1);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) pane(x + (i - (nx - 1) / 2) * (w / nx) * 0.94, y + 3.1 + j * 2.1, z + d / 2 + 0.05, (w / nx) * 0.55, 1.15, 0, 0.35);
      for (const s of [-1, 1]) for (const k of [-0.25, 0.25]) pane(x + s * (w / 2 + 0.05), y + 3.1 + j * 2.1, z + k * d, d * 0.28, 1.15, (s * PI) / 2, 0.35);
    }
    const t = y + h;
    if (top === 0) orb(x, t - 0.2, z, w * 0.46, cap("#ff9f80"), [1, 0.75, d / w]);
    if (top === 1) add("thing", new T.ConeGeometry(w * 0.66, w * 0.8, 4), [x, t + w * 0.38, z], [0, PI / 4, 0], cap("#5fb3c9"), [1, 1, d / w]);
    if (top === 2) {
      box(x, t + 0.8, z, w * 0.66, 2, d * 0.66, c, 0.4);
      rod(x, t + 3.4, z, 0.1, 0.16, 3.6, "#f6f1ea");
      orb(x, t + 5.3, z, 0.34, "#ff7f6b");
    }
    if (top === 3) {
      box(x, t + 0.1, z, w + 0.4, 0.4, d + 0.4, "#fff6e6", 0.15);
      for (let k = -1; k < 2; k++) orb(x + k * w * 0.28, t + 0.9, z, w * 0.17, cap(season.leaf[(k + 1) % season.leaf.length]));
    }
    if (top === 4) {
      rod(x, t - h * 0.16, z + d / 2 + 0.12, w * 0.3, w * 0.3, 0.2, "#fffaf0", [PI / 2, 0, 0], 24);
      box(x, t - h * 0.16 + w * 0.09, z + d / 2 + 0.26, 0.16, w * 0.2, 0.06, "#5b463c", 0);
      box(x + w * 0.07, t - h * 0.16, z + d / 2 + 0.26, w * 0.16, 0.16, 0.06, "#5b463c", 0);
      add("thing", new T.ConeGeometry(w * 0.62, w * 1.1, 20), [x, t + w * 0.5, z], 0, cap("#e96d8c"));
    }
  };
  const PASTEL = ["#ffd3c2", "#ffe7b3", "#cdebd8", "#c9e4fb", "#e2d5fa", "#ffd1e0", "#fff3dc", "#bfe3df"];
  for (const [z, from, to, low, tall] of [[-82, -74, 92, 7, 9], [-96, -92, 112, 10, 13], [-112, -112, 132, 13, 19]])
    for (let x = from, k = 0; x < to; k++) {
      const w = 5.5 + rnd() * 4.5,
        mid = 1 - Math.min(1, Math.abs(x - 9) / 120);
      tower(x + w / 2, z + rnd() * 5, w, low + (0.35 + 0.65 * mid) * rnd() * tall, 5 + rnd() * 3, PASTEL[(k * 3 + ((rnd() * 3) | 0)) % 8], k % 7 === 3 ? 4 : (rnd() * 4) | 0);
      x += w + 1 + rnd() * (z === -82 ? 9 : 4);
    }

  // ---- hills and mountains at the very end ----

  for (let k = 0; k < 15; k++) {
    const x = -150 + k * 23 + rnd() * 8,
      r = 20 + rnd() * 14;
    add("thing", new T.SphereGeometry(r, 20, 12, 0, PI * 2, 0, PI / 2), [x, STEP * 2 - 2, -138 - rnd() * 14], 0, new T.Color(season.grass).lerp(new T.Color("#5fa37e"), 0.35 + rnd() * 0.3), [1.25, 0.95 + rnd() * 0.5, 0.7]);
  }
  for (const [x, h, r] of [[-64, 62, 42], [-24, 50, 34], [74, 66, 46], [120, 48, 36]]) {
    const z = -172;
    add("thing", new T.ConeGeometry(r, h, 9), [x, h / 2, z], [0, x, 0], "#8fa9c9");
    add("thing", new T.ConeGeometry(r * 0.36, h * 0.36, 9), [x, h * 0.823, z + 0.4], [0, x, 0], "#ffffff", [1.05, 1, 1.05]);
  }

  // ---- small things: fences, lamps, benches, blossom ----

  const lampsAt = [];
  const lamp = (x, z) => {
    const y = level(x, z);
    rod(x, y + 1.5, z, 0.07, 0.11, 3, "#5d7f74");
    rod(x, y + 0.12, z, 0.2, 0.26, 0.24, "#5d7f74");
    add("pane", new T.SphereGeometry(0.27, 16, 12), [x, y + 3.15, z], 0, "#ffe9ac");
    add("thing", new T.ConeGeometry(0.38, 0.28, 16), [x, y + 3.48, z], 0, cap("#5d7f74"));
    shade(x, z, 1, 1, y + 0.05);
    lampsAt.push([x, y + 3.1, z]);
  };
  for (const x of [-2.9, 20.9, -13.4, 36, -24, 45]) lamp(x, 5.1);
  for (const [x, z] of [[2, -25], [-16, -26], [33.5, -25], [13, -24.5], [-27, -25.5], [18, -48], [-9, -49]]) lamp(x, z);
  const fence = (x0, x1, z) => {
    for (let x = x0; x <= x1; x += 0.5) {
      box(x, 0.42, z, 0.2, 0.84, 0.1, cap("#fff8ea"), 0);
    }
    for (const y of [0.28, 0.6]) box((x0 + x1) / 2, y, z + 0.06, x1 - x0 + 0.3, 0.1, 0.06, "#f3e6cf", 0.02);
  };
  fence(-27, -23.6, 3.4);
  fence(36.5, 43, 3.4);
  for (const [x, turn] of [[-4.9, 0], [21.9, 0]])
    at(x, 0, 4.2, turn, () => {
      shade(0, 0, 2.2, 1.2);
      for (const k of [0, 0.22]) box(0, 0.48, k, 1.5, 0.09, 0.18, "#d99a63", 0.03);
      for (const k of [0.72, 0.95]) box(0, k, -0.14, 1.5, 0.15, 0.07, "#d99a63", 0.03);
      for (const s of [-1, 1]) box(s * 0.6, 0.24, 0.1, 0.1, 0.48, 0.42, "#8b6a55", 0.03);
    });

  // ---- trees, bushes and flowers, drawn many at a time ----

  // Every tree is painted in its own green, which is multiplied with these colours: snow must undo that to be white
  const green = new T.Color(season.leaf[1]);
  const snowy = (g) => {
    if (!season.snow) return g;
    const n = g.attributes.normal,
      c = g.attributes.color;
    for (let i = 0; i < n.count; i++) if (n.getY(i) > 0.38) c.setXYZ(i, 0.86 / green.r, 0.9 / green.g, 0.95 / green.b);
    return g;
  };
  const ball = (x, y, z, r, c, s = 1) => snowy(paintGeo(place(new T.SphereGeometry(r, 12, 8), [x, y, z], undefined, [1, s, 1]), c)),
    trunk = (h, r) => paintGeo(place(new T.CylinderGeometry(r * 0.75, r * 1.15, h, 8), [0, h / 2, 0]), "#a8754f");
  const KINDS = {
    round: [trunk(1.4, 0.24), ball(0, 2.5, 0, 1.25, "#fff", 0.86), ball(-0.72, 2.05, 0.3, 0.8, "#eee", 0.9), ball(0.76, 2.1, 0.22, 0.78, "#f6f6f6", 0.9), ball(0.05, 3.2, 0.05, 0.8, "#fff", 0.85), ball(0.1, 2.05, 0.72, 0.72, "#f2f2f2", 0.85)],
    fir: [trunk(0.9, 0.2), ...[[1.35, 1.5, 1.35], [1.05, 1.35, 2.25], [0.72, 1.25, 3.1]].map(([r, h, y]) => snowy(paintGeo(place(new T.ConeGeometry(r, h, 11), [0, y, 0]), "#fff")))],
    bush: [ball(0, 0.35, 0, 0.55, "#fff", 0.85), ball(0.42, 0.28, 0.08, 0.4, "#f0f0f0", 0.85), ball(-0.4, 0.28, 0.1, 0.42, "#f4f4f4", 0.85)],
    flower: [
      paintGeo(place(new T.CylinderGeometry(0.03, 0.03, 0.34, 5), [0, 0.17, 0]), "#5aa052"),
      ...Array.from({ length: 5 }, (_, k) => paintGeo(place(new T.SphereGeometry(0.085, 5, 3), [Math.sin(k * 1.257) * 0.1, 0.38 + Math.cos(k * 1.257) * 0.1, 0.02], undefined, [1, 1, 0.5]), "#ffffff")),
      paintGeo(place(new T.SphereGeometry(0.06, 6, 5), [0, 0.38, 0.06]), "#ffd24a"),
    ],
  };
  const spots = { round: [], fir: [], bush: [], flower: [] };
  const taken = [];
  const free = (x, z, r) => {
    if (x > -1.6 && x < 19.6 && z > -2.2 && z < 9.6) return false; // the office and the view on it
    if (z > 5.2 && z < 9.8) return false;
    if (Math.abs(x - river(z)) < 3.2 + r * 0.4) return false;
    if (Math.abs(z - C1(x)) < 1.6 || Math.abs(z - C2(x)) < 1.6) return false;
    return taken.every(([a, b, q]) => Math.hypot(a - x, b - z) > q + r);
  };
  for (const [x, z] of [[-8.6, -2.6], [25, -2.2], [-18.5, -3.2], [40, -2.6], [50, -3], [-29, -2.6], [-40, -3], [-5, -14.5], [22.5, -14], [40, -13], [-20, -14], [-33, -13.5], [-10, -31], [-1.5, -33], [8, -30.5], [17.5, -33], [25, -30], [39, -32], [-22, -32], [-36, -31], [52, -31], [-16, -55], [-4, -57], [13, -56], [22, -58], [40, -56], [-30, -57], [-13, -50]])
    taken.push([x, z, 3.5]);
  const plant = (kind, x, z, s, c, r) => {
    if (r && !free(x, z, r)) return;
    if (r) taken.push([x, z, r]);
    spots[kind].push([x, level(x, z), z, s, c]);
    if (kind === "round" || kind === "fir") shade(x, z, 3.4 * s, 3 * s, level(x, z) + 0.04);
  };
  const leaf = () => pick(season.leaf),
    fir = () => pick(season.snow ? ["#4f8f76", "#458368"] : ["#4b9a67", "#3f8a5c", "#57a670"]);
  // two that frame the office, then the woods
  plant("round", -3.3, 2.2, 1.15, leaf());
  plant("round", 21.5, 1.6, 1.1, leaf());
  taken.push([-3.3, 2.2, 1.6], [21.5, 1.6, 1.6]);
  for (let k = 0; k < (small ? 240 : 420); k++) {
    const x = -75 + rnd() * 170,
      z = -74 + rnd() * 78;
    if (rnd() > 0.4) plant("round", x, z, 0.85 + rnd() * 0.45, leaf(), 1.5);
    else plant("fir", x, z, 0.9 + rnd() * 0.5, fir(), 1.3);
  }
  for (let k = 0; k < 90; k++) plant("bush", -45 + rnd() * 110, -18 + rnd() * 22, 0.7 + rnd() * 0.5, leaf(), 0.7);
  for (let k = 0; k < (small ? 60 : 110); k++) {
    const x = -50 + rnd() * 120,
      z = rnd() > 0.35 ? -16 + rnd() * 20 : 10 + rnd() * 9,
      c = pick(FLOWERS);
    for (let j = 0; j < 5; j++) {
      const a = x + (rnd() - 0.5) * 1.7,
        b = z + (rnd() - 0.5) * 1.1;
      if (free(a, b, 0.1)) plant("flower", a, b, 1 + rnd() * 0.4, c);
    }
  }
  for (let x = -1.1; x < 0; x += 0.34) for (const s of [0, 19.05]) plant("flower", x + s + 0.05, 5.05 + (x % 0.3), 1.05, pick(FLOWERS));
  const q = new T.Object3D(),
    tint = new T.Color();
  for (const [kind, parts] of Object.entries(KINDS)) {
    const list = spots[kind],
      o = new T.InstancedMesh(mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g))), M.tree, list.length);
    list.forEach(([x, y, z, s, c], i) => {
      q.position.set(x, y, z);
      q.rotation.set(0, i * 2.4, 0);
      q.scale.setScalar(s);
      q.updateMatrix();
      o.setMatrixAt(i, q.matrix);
      o.setColorAt(i, tint.set(c));
    });
    o.frustumCulled = false; // it bends away from where three.js thinks it is
    o.receiveShadow = true;
    group.add(o);
  }

  // ---- what never moves becomes a few big meshes ----

  const settle = (to) => {
    for (const [bin, list] of bins) {
      if (!list.length) continue;
      for (const g of list) for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv", "color"].includes(k)) g.deleteAttribute(k);
      const o = new T.Mesh(mergeGeometries(list), M[bin]);
      o.frustumCulled = false;
      o.receiveShadow = bin === "grass" || bin === "thing";
      if (bin === "shade") o.renderOrder = 1;
      to.add(o);
    }
    bins.clear();
    return to;
  };
  settle(group);

  // ---- what moves ----

  const piece = (x, y, z, draw) => {
    const g = new T.Group();
    draw();
    settle(g);
    g.position.set(x, y, z);
    group.add(g);
    return g;
  };
  // A wheel on the second cliff, a windmill on the first
  const WY = STEP * 2 + 10.5;
  const wheel = piece(-20, WY, -68, () => {
    add("thing", new T.TorusGeometry(9, 0.28, 8, 48), [0, 0, 0], 0, "#fff6e6");
    add("thing", new T.TorusGeometry(6.2, 0.16, 6, 40), [0, 0, 0], 0, "#ffd3c2");
    for (let k = 0; k < 12; k++) rod(Math.sin((k * PI) / 6) * 4.5, Math.cos((k * PI) / 6) * 4.5, 0, 0.1, 0.1, 9, "#fff6e6", [0, 0, (-k * PI) / 6], 6);
    for (let k = 0; k < 24; k++) add("pane", new T.SphereGeometry(0.28, 8, 6), [Math.sin((k * PI) / 12) * 9, Math.cos((k * PI) / 12) * 9, 0.35], 0, LIT[k % 4]);
    rod(0, 0, 0, 0.9, 0.9, 1.2, "#ff8f7a", [PI / 2, 0, 0], 20);
  });
  const cabins = Array.from({ length: 12 }, (_, k) =>
    piece(0, 0, -68, () => {
      box(0, -0.9, 0, 1.7, 1.5, 1.5, ROOF[k % 6], 0.35);
      pane(0, -0.72, 0.78, 1.15, 0.65, 0, 0);
      orb(0, -0.2, 0, 0.9, "#fff6e6", [1, 0.4, 0.9]);
    }),
  );
  piece(-20, STEP * 2, -68, () => {
    for (const s of [-1, 1]) for (const z of [-1.1, 1.1]) rod(s * 2.4, 5.2, z, 0.22, 0.3, 11.5, "#ffb29c", [0, 0, s * 0.45], 8);
    box(0, 0.4, 0, 12, 0.8, 4, "#ffe7b3", 0.2);
  });
  piece(-13, STEP * 2, -50, () => {
    rod(0, 3, 0, 1.3, 2, 6, "#fff1d8", 0, 14);
    add("thing", new T.ConeGeometry(1.75, 1.9, 14), [0, 6.9, 0], 0, cap("#e8734f"));
    pane(0, 3.6, 1.72, 0.7, 0.9, 0, 0);
    box(0, 1, 1.9, 1, 1.9, 0.2, "#b47b4e", 0.1);
    shade(0, 0, 6, 5, 0.05);
  });
  const sails = piece(-13, STEP * 2 + 5.6, -48.2, () => {
    for (let k = 0; k < 4; k++) {
      const a = (k * PI) / 2,
        u = [Math.sin(a), Math.cos(a)];
      box(u[0] * 2, u[1] * 2, 0, 0.16, 4, 0.12, "#a8754f", 0, [0, 0, -a]);
      box(u[0] * 2.5 + u[1] * 0.42, u[1] * 2.5 - u[0] * 0.42, 0.05, 0.8, 2.7, 0.06, "#fffaf0", 0, [0, 0, -a]);
    }
    orb(0, 0, 0.1, 0.34, "#ff8f7a");
  });
  // A small train over a long white bridge before the city
  const RAIL = STEP * 2 + 4.4;
  for (let x = -110; x < 130; x += 6)
    at(x, 0, -74, 0, () => {
      box(0, RAIL - 0.3, 0, 6.05, 0.6, 2.4, "#fff3e0", 0.05);
      box(0, STEP * 2 + 1.9, 0, 1, 4.2, 1.6, "#f6e2c8", 0.1);
      box(0, RAIL + 0.25, 1.1, 6.05, 0.14, 0.1, "#e9c9a6", 0);
    });
  settle(group);
  const train = [0, 1, 2, 3].map((k) =>
    piece(0, RAIL, -74, () => {
      const c = k ? "#7cc4b2" : "#ff8f7a";
      box(0, 1.05, 0, 5.2, 1.9, 1.9, c, 0.35);
      box(0, 2.08, 0, 5, 0.3, 1.7, cap("#fff6e6"), 0.14);
      for (let j = -1; j < 2; j++) pane(j * 1.5, 1.35, 0.98, 1.05, 0.8, 0, 0);
      box(0, 0.2, 0, 4.6, 0.3, 1.6, "#6a5a58", 0.05);
      if (!k) orb(2.5, 0.9, 0, 0.3, "#ffe9ac");
    }),
  );
  // Hot-air balloons, and a present that hangs from a small one
  const balloon = (c, d, s) =>
    piece(0, 0, 0, () => {
      for (let k = 0; k < 10; k++) add("thing", new T.SphereGeometry(2.6 * s, 4, 16, (k * PI) / 5, PI / 5), [0, 0, 0], 0, k % 2 ? c : d, [1, 1.12, 1]);
      add("thing", new T.CylinderGeometry(1.1 * s, 0.55 * s, 1 * s, 16, 1, true), [0, -2.75 * s, 0], 0, d);
      for (const a of [-1, 1]) for (const b of [-1, 1]) rod(a * 0.45 * s, -3.6 * s, b * 0.45 * s, 0.03, 0.03, 1.2 * s, "#8b6a55", 0, 5);
      box(0, -4.5 * s, 0, 1.2 * s, 0.85 * s, 1.2 * s, "#c98d5c", 0.15);
    });
  const flying = [
    [balloon("#ff8f7a", "#fff6e6", 1), -30, 27, -52, 0.35],
    [balloon("#6fb7e8", "#ffe7b3", 0.9), 46, 32, -66, 0.28],
  ];
  const gift = piece(0, 0, 0, () => {
    orb(0, 0, 0, 0.55, "#ff6f7f", [1, 1.15, 1]);
    rod(0, -1.1, 0, 0.012, 0.012, 1.1, "#ffffff", 0, 5);
    box(0, -1.95, 0, 0.66, 0.6, 0.66, "#7cc4f0", 0.05);
    box(0, -1.95, 0, 0.15, 0.63, 0.69, "#fff3a8", 0.02);
    box(0, -1.95, 0, 0.69, 0.63, 0.15, "#fff3a8", 0.02);
  });
  // Round white clouds
  const clouds = Array.from({ length: small ? 8 : 13 }, (_, k) => {
    const list = [];
    for (let j = 0; j < 7; j++) {
      const r = 2.2 + rnd() * 2.2 - Math.abs(j - 3) * 0.45;
      list.push(place(new T.SphereGeometry(Math.max(0.9, r), 14, 10), [(j - 3) * 2.2, r * 0.42, (rnd() - 0.5) * 1.6], undefined, [1.15, 0.8, 0.8]).toNonIndexed());
    }
    const o = new T.Mesh(mergeGeometries(list), M.cloud);
    o.frustumCulled = false;
    o.userData = { x: -120 + k * 21 + rnd() * 9, v: 0.35 + rnd() * 0.45 };
    o.position.set(0, 33 + ((k * 7) % 5) * 7.5, -118 - (k % 3) * 9);
    o.scale.setScalar(0.85 + rnd() * 0.7);
    group.add(o);
    return o;
  });

  // The neighbours: animals who go for a walk past the office
  const neighbour = (fur, belly, coat, ears) =>
    piece(0, 0, 0, () => {
      for (const s of [-1, 1]) orb(s * 0.13, 0.08, 0.05, 0.12, fur, [1, 0.7, 1.4]);
      add("thing", new T.CylinderGeometry(0.15, 0.3, 0.5, 18), [0, 0.38, 0], 0, coat);
      orb(0, 0.62, 0, 0.16, coat);
      for (const s of [-1, 1]) {
        rod(s * 0.27, 0.47, 0.02, 0.06, 0.07, 0.32, coat, [0, 0, s * 0.55], 10);
        orb(s * 0.35, 0.33, 0.02, 0.08, fur);
        orb(s * 0.13, 0.98, 0.295, 0.045, "#33211c", [0.85, 1.5, 0.5]);
        orb(s * 0.145, 1.0, 0.315, 0.014, "#ffffff");
        orb(s * 0.23, 0.88, 0.25, 0.05, "#ff9c94", [1, 0.7, 0.5]);
        if (ears === "long") orb(s * 0.13, 1.42, -0.02, 0.1, fur, [0.85, 2.6, 0.6]), orb(s * 0.13, 1.42, 0.035, 0.06, "#ffc9c9", [0.8, 2.7, 0.4]);
        if (ears === "round") orb(s * 0.25, 1.22, 0, 0.12, fur, [1, 1, 0.6]), orb(s * 0.25, 1.22, 0.06, 0.07, belly, [1, 1, 0.4]);
        if (ears === "sharp") add("thing", new T.ConeGeometry(0.13, 0.26, 10), [s * 0.2, 1.25, 0], [0, 0, -s * 0.32], fur, [1, 1, 0.6]);
      }
      orb(0, 0.93, 0, 0.35, fur, [1.06, 0.94, 0.95]);
      orb(0, 0.86, 0.27, 0.14, belly, [1.15, 0.75, 0.7]);
      orb(0, 0.92, 0.37, 0.035, "#4a2f28", [1.3, 0.9, 0.8]);
      orb(0, 0.3, -0.3, ears === "sharp" ? 0.09 : 0.08, fur, ears === "sharp" ? [0.7, 0.7, 2] : [1, 1, 1]);
      shade(0, 0, 1, 0.9, 0.07);
    });
  const walkers = [
    [neighbour("#f4d9c0", "#fff6ea", "#6fb7e8", "long"), -14, 6.4, 0.75],
    [neighbour("#b98258", "#f1d9b8", "#ff8f7a", "round"), 27, 7.6, -0.6],
    [neighbour("#9aa3b8", "#ffffff", "#ffd24a", "sharp"), 3, 8.4, 0.9],
    [neighbour("#ffffff", "#ffe9ea", "#8fd0a8", "round"), 44, 6.9, -0.8],
    [neighbour("#e8a04f", "#fff1dc", "#b57ad0", "sharp"), -31, 8.1, 0.65],
  ];

  // Light in the dark, and smoke: soft round sprites
  const soft = (() => {
    const c = document.createElement("canvas"),
      x = c.getContext("2d");
    c.width = c.height = 64;
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "#fff");
    g.addColorStop(0.4, "#fff6");
    g.addColorStop(1, "#fff0");
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    return new T.CanvasTexture(c);
  })();
  const sink = (x, y, z) => y - 0.0009 * Math.max(0, Math.hypot(x - 9, z) - 26) ** 2; // the same bend as in the shader
  const halo = new T.SpriteMaterial({ map: soft, color: "#ffc978", transparent: true, blending: T.AdditiveBlending, depthWrite: false });
  for (const [x, y, z] of lampsAt) {
    const s = new T.Sprite(halo);
    s.position.set(x, sink(x, y, z), z);
    s.scale.setScalar(3.4);
    s.renderOrder = 5;
    group.add(s);
  }
  const puffs = smokes.slice(0, 9).flatMap(([x, y, z], k) =>
    [0, 1, 2, 3].map((j) => {
      const s = new T.Sprite(new T.SpriteMaterial({ map: soft, color: "#ffffff", transparent: true, depthWrite: false }));
      s.renderOrder = 5;
      s.userData = { x, y: sink(x, y, z), z, at: j / 4 + k * 0.13 };
      group.add(s);
      return s;
    }),
  );

  // Snow, blossom or leaves in the air; fireflies on a summer night
  const N = small ? 260 : 620,
    air = new T.BufferGeometry();
  air.setAttribute("position", new T.Float32BufferAttribute(Array.from({ length: N }, () => [-36 + rnd() * 90, rnd() * 42, -48 + rnd() * 46]).flat(), 3));
  air.setAttribute("phase", new T.Float32BufferAttribute(Array.from({ length: N }, () => rnd() * 40), 1));
  const flakes = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { t: { value: 0 }, fast: { value: season.fast || 0 }, fly: { value: season.fall ? 0 : 1 }, tone: { value: new T.Color(season.fall || "#eaff8a") }, alpha: { value: 1 }, size: { value: 1 } },
    vertexShader: `attribute float phase; uniform float t, fast, fly, size; varying float on;
      void main() {
        vec3 p = position;
        if (fly > 0.5) { p.y = 0.5 + mod(p.y, 3.0) + sin(t * 0.8 + phase) * 0.5; p.x += sin(t * 0.5 + phase * 2.0) * 1.5; on = pow(max(0.0, sin(t * 1.3 + phase)), 2.0); }
        else { p.y = mod(p.y - t * fast * (0.8 + fract(phase) * 0.5), 42.0); p.x += sin(t * 0.7 + phase) * 1.1; on = 1.0; }
        vec4 q = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * q;
        gl_PointSize = size * (0.14 + fract(phase * 7.0) * 0.1) / -q.z;
      }`,
    fragmentShader: `uniform vec3 tone; uniform float alpha; varying float on;
      void main() { float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(tone, alpha * on * smoothstep(0.5, 0.34, d)); 
      #include <colorspace_fragment>
      }`,
  });
  const fall = new T.Points(air, flakes);
  fall.frustumCulled = false;
  fall.renderOrder = 6;
  group.add(fall);

  // The sky: by day light blue, at night with stars; the sun or the moon stands behind the town
  const sky = new T.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { top: { value: new T.Color() }, low: { value: new T.Color() }, night: { value: 0 }, t: { value: 0 }, back: { value: new T.Matrix4() }, orb: { value: new T.Vector3() }, orbTone: { value: new T.Color() } },
    vertexShader: "varying vec2 at; void main() { at = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }",
    fragmentShader: `varying vec2 at; uniform vec3 top, low, orb, orbTone; uniform float night, t; uniform mat4 back;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5); }
      void main() {
        vec4 a = back * vec4(at, 1.0, 1.0), b = back * vec4(at, -1.0, 1.0);
        vec3 d = normalize(a.xyz / a.w - b.xyz / b.w);
        vec3 c = mix(low, top, smoothstep(-0.03, 0.26, d.y));
        vec2 g = vec2(atan(d.x, -d.z), d.y) * 90.0, cell = floor(g), f = fract(g) - 0.5;
        float r = h(cell);
        vec2 off = vec2(h(cell + 3.0), h(cell + 9.0)) * 0.6 - 0.3;
        float star = step(0.9, r) * smoothstep(0.1, 0.02, length(f - off)) * (0.6 + 0.4 * sin(t * 1.6 + r * 90.0));
        c += star * night * smoothstep(0.0, 0.1, d.y);
        float s = acos(clamp(dot(d, normalize(orb)), -1.0, 1.0));
        c = mix(c, orbTone, smoothstep(0.034, 0.031, s));
        c += orbTone * 0.28 * exp(-s * 16.0);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const dome = new T.Mesh(new T.PlaneGeometry(2, 2), sky);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  group.add(dome);
  dome.onBeforeRender = (gl, scene, cam) => {
    sky.uniforms.back.value.copy(cam.matrixWorld).multiply(cam.projectionMatrixInverse);
    flakes.uniforms.size.value = (gl.getDrawingBufferSize(new T.Vector2()).y / 2) * cam.projectionMatrix.elements[5];
  };

  const mix3 = (day, gold, dark, l, out) => out.set(day).lerp(tint.set(gold), l.gold).lerp(tint.set(dark), l.night * (1 - l.gold * 0.5));

  return {
    group,
    snow: Boolean(season.snow),
    // Sets the colours for an hour of the day
    light(hour) {
      const l = lightAt(hour),
        u = sky.uniforms;
      mix3("#4db4f2", "#8f8fd6", "#131f52", l, u.top.value);
      mix3(season.snow ? "#dff1fb" : "#cdf1f7", "#ffbf8c", "#4460a8", l, u.low.value);
      shared.uHaze.value.copy(u.low.value).lerp(u.top.value, 0.12);
      shared.uNight.value = u.night.value = l.night;
      shared.uGlass.value.set("#c4ebfa").lerp(tint.set("#ffd9ae"), l.gold * 0.6);
      M.cloud.emissiveIntensity = 0.45 - l.night * 0.37;
      M.cloud.emissive.set("#ffffff").lerp(tint.set("#ffb9a0"), l.gold);
      halo.opacity = 0.6 * l.night;
      flakes.uniforms.alpha.value = season.fall ? 0.92 - l.night * 0.25 : l.night;
      fall.visible = flakes.uniforms.alpha.value > 0.02;
      const dark = l.night > 0.5;
      u.orb.value.set(dark ? -0.33 : 0.3, dark ? 0.19 : 0.1 + 0.1 * (1 - l.gold), -1);
      u.orbTone.value.set(dark ? "#fff6d6" : l.gold > 0.4 ? "#ffd08a" : "#fffbe6");
      for (const p of puffs) p.material.color.set(dark ? "#8f9cc8" : "#ffffff");
      return l;
    },
    // Moves everything that moves. `t`: seconds
    tick(t) {
      const a = t * 0.06;
      wheel.rotation.z = -a;
      cabins.forEach((c, k) => c.position.set(-20 + Math.sin((k * PI) / 6 + a) * 9, WY + Math.cos((k * PI) / 6 + a) * 9, -68));
      sails.rotation.z = -t * 0.5;
      train.forEach((c, k) => (c.position.x = ((t * 6 + 110) % 330) - 130 - k * 5.5));
      for (const c of clouds) c.position.x = ((c.userData.x + 130 + t * c.userData.v) % 280) - 130;
      flying.forEach(([o, x, y, z, v], k) => o.position.set(x + Math.sin(t * 0.05 + k) * 5, y + Math.sin(t * v + k) * 1.1, z));
      gift.position.set(((t * 0.55 + 30) % 90) - 32, 13 + Math.sin(t * 0.7) * 0.5, -7);
      gift.rotation.z = Math.sin(t * 1.1) * 0.08;
      for (const [o, x, z, v] of walkers) {
        const go = ((((x + 42 + t * v) % 102) + 102) % 102) - 42,
          hop = Math.sin(t * 7.5 * Math.abs(v) + x),
          on = Math.abs(go - river(7.4)) < 3.5 ? Math.cos(((go - river(7.4)) / 7) * PI) * 0.75 : 0;
        o.position.set(go, 0.06 + on + Math.abs(hop) * 0.07, z);
        o.rotation.set(0, (v > 0 ? 1 : -1) * 1.15, hop * 0.07);
      }
      for (const p of puffs) {
        const k = (p.userData.at + t * 0.14) % 1;
        p.position.set(p.userData.x + k * 1.1, p.userData.y + k * 3, p.userData.z);
        p.scale.setScalar(0.5 + k * 1.7);
        p.material.opacity = 0.7 * (1 - k) * Math.min(1, k * 6);
      }
      waves.offset.y = t * 0.11;
      flakes.uniforms.t.value = sky.uniforms.t.value = t;
    },
  };
}
