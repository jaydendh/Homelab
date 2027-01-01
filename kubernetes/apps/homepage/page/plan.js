// The office: a floating stage with platforms above it, and how to walk through it. No drawing here.
// All sizes are metres. The tower with the elevator and the stairs stands at x 6 to 12. On even floors the
// platforms touch it. On odd floors they hang 4.4 m further out, and a bridge leads to each of them.
// The stage at the bottom has all of that width. People find their way on a 20 cm grid per floor.
export const FLOOR = 3.2, WING = 4.4, LEFT = -WING, RIGHT = 18 + WING;
const CELL = 0.2, WIDE = Math.round((RIGHT - LEFT) / CELL), DEEP = 27, PI = Math.PI;
// Where something at x ends up on floor f: left of the tower and right of it, an odd floor is moved out
export const slide = (f, x) => (f % 2 ? (x <= 6 ? x - WING : x >= 12 ? x + WING : x) : x);
const at = (f, x, z, face, ax, az) => ({ f, x: slide(f, x), z, face, ax: ax && slide(f, ax), az }); // ax, az: where to walk to before sitting down

export class Building {
  constructor() {
    this.floors = 0;
    this.off = []; // offices: [left wall, floor, 1 or -1 for a mirrored one]
    this.grids = [];
    this.spots = {
      printer: [at(0, 13.75, 1.65, PI - 0.45), at(0, 14.5, 1.7, PI + 0.5)],
      server: [at(1, 1.4, 1.75, PI - 0.5), at(1, 2.9, 1.75, PI + 0.4), at(1, 4.4, 1.75, PI - 0.4)],
      coffee: [at(0, 1.0, 1.4, PI - 0.6), at(0, 2.05, 1.4, PI + 0.6)],
      sofa: [at(0, 3.95, 1.95, -0.1, 3.3, 2.8), at(0, 4.85, 1.95, 0.15, 5.3, 2.85)],
      train: [at(0, -3.15, 1.9, PI / 2), at(0, -1.25, 1.9, -PI / 2)],
      trophy: [at(0, 19.5, 2.9, PI - 0.25), at(0, 20.9, 2.9, PI + 0.25)],
      terrace: [],
      // side by side behind the table first, then its two ends
      meet: [...[14.55, 15.25, 13.85, 15.95].map((x) => at(1, x, 1.1, 0, x, 0.45)), at(1, 13.22, 2, PI / 2, 13.0, 2.75), at(1, 16.58, 2, -PI / 2, 16.8, 2.75)],
    };
    this.draft(0);
  }

  // Two shared floors, then four offices a floor. The top floor has two and the roof terrace.
  // Returns true when the building changed. It never gets smaller while the page is open.
  draft(agents) {
    const floors = 2 + Math.ceil((Math.max(agents, 1) + 2) / 4);
    if (floors <= this.floors) return false;
    this.floors = floors;
    const top = floors - 1, off = this.off;
    off.length = 0;
    for (let f = 2; f < floors; f++) {
      off.push([slide(f, 0), f, 1], [slide(f, 3), f, -1]);
      if (f < top) off.push([slide(f, 12), f, 1], [slide(f, 15), f, -1]);
    }
    this.grids = Array.from({ length: floors }, () => new Uint8Array(WIDE * DEEP));
    this.furnish(top);
    this.spots.terrace = [at(top, 14.3, 4.75, -0.2), at(top, 15.9, 4.8, 0.25)];
    return true;
  }

  // x of a place in office i, `d` metres from the wall behind the desk
  inOffice(i, d) {
    const [left, , side] = this.off[i];
    return side > 0 ? left + d : left + 3 - d;
  }

  desk(i) {
    return { f: this.off[i][1], x: this.inOffice(i, 1.62), z: 1.72, face: -1.15 * this.off[i][2], ax: this.inOffice(i, 2.25), az: 1.9 };
  }

  // Is there something to stand on? A little room at the edges, where feet may stick out.
  solid(f, x, z) {
    if (z < 0 || z > 5.4 || x < LEFT || x > RIGHT) return false;
    if (f === 0 || (x > 5.9 && x < 12.1)) return true;
    return f % 2 ? x < 1.7 || x > 16.3 || z > 3.8 : x > -0.05 && x < 18.05;
  }

  // Marks what can't be walked through: walls, glass and furniture.
  furnish(top) {
    const mark = (f, test) => {
      for (let j = 0; j < DEEP; j++) for (let i = 0; i < WIDE; i++) if (test(LEFT + (i + 0.5) * CELL, (j + 0.5) * CELL)) this.grids[f][j * WIDE + i] = 1;
    };
    const put = (f, x0, z0, x1, z1, room = 0.2) => mark(f, (x, z) => x > x0 - room && x < x1 + room && z > z0 - room && z < z1 + room);
    const block = (f, x0, z0, x1, z1, room) => { // as if every floor was an even one
      const d = slide(f, (x0 + x1) / 2) - (x0 + x1) / 2;
      put(f, x0 + d, z0, x1 + d, z1, room);
    };
    const glass = (f, x0, x1, doors) => {
      let from = x0;
      for (const door of doors) {
        block(f, from, 3.85, door - 0.42, 3.95, 0.14);
        from = door + 0.42;
      }
      block(f, from, 3.85, x1, 3.95, 0.14);
    };
    for (let f = 0; f <= top; f++) {
      put(f, LEFT - 1, -1, RIGHT + 1, 0.1);
      put(f, LEFT - 1, 5.3, RIGHT + 1, 6, 0.1);
      put(f, LEFT - 1, -1, LEFT + 0.05, 6);
      put(f, RIGHT - 0.05, -1, RIGHT + 1, 6);
      if (!f) for (const x of [0, 18]) put(f, x - 0.05, 0, x + 0.05, 3.9);
      else if (f % 2) for (const [a, b] of [[1.6, 6], [12, 16.4]]) put(f, a, -1, b, 3.9); // the air beside the bridges
      else for (const [a, b] of [[LEFT - 1, 0.05], [17.95, RIGHT + 1]]) put(f, a, -1, b, 6);
      block(f, 6.3, 0, 8.3, 2.45, 0.15); // elevator
      block(f, 8.3, 0, 12, 2.95, 0.1); // stairs
      for (const x of f < 2 ? [6, 12] : [3, 6, 12, ...(f < top ? [15] : [])]) block(f, x - 0.05, 0, x + 0.05, 3.9);
      block(f, 11.4, 3.2, 11.9, 3.7, 0.1);
      if (f < 2) continue;
      glass(f, 0, 3, [2.5]);
      glass(f, 3, 6, [3.5]);
      if (f < top) {
        glass(f, 12, 15, [14.5]);
        glass(f, 15, 18, [15.5]);
      }
    }
    glass(0, 0, 6, [3.5]);
    glass(0, 12, 18, [14.6]);
    glass(1, 0, 6, [4.9]);
    glass(1, 12, 18, [13.1]);
    this.off.forEach(([, f, side], i) => {
      const b = (a, z0, c, z1, room) => {
        const p = this.inOffice(i, a), q = this.inOffice(i, c);
        put(f, Math.min(p, q), z0, Math.max(p, q), z1, room);
      };
      b(0.1, 0, 1.3, 0.55, 0.1);
      b(2.4, 0.2, 2.85, 0.65, 0.1);
      b(1.45, 1.5, 1.8, 1.95, 0.12);
      mark(f, (x, z) => { // the desk stands at an angle
        const a = 1.15, dx = (x - this.inOffice(i, 0.95)) * side, dz = z - 2.02;
        return Math.abs(-dx * Math.sin(a) + dz * Math.cos(a)) < 0.56 && Math.abs(dx * Math.cos(a) + dz * Math.sin(a)) < 0.98;
      });
    });
    for (const b of [[0.3, 0, 3.05, 0.75], [3.2, 1.35, 5.6, 2.4], [4, 2.65, 4.8, 3.45, 0.12], [0.2, 3.05, 0.7, 3.55, 0.1], [5.55, 1.35, 5.9, 1.65, 0.1], [13.5, 0.2, 14.5, 1.1], [12.1, 0, 13.4, 0.75], [15.5, 0.9, 17.7, 1.8], [17.2, 2.4, 17.7, 3], [12.2, 3, 12.7, 3.5, 0.1], [6, 3.05, 6.5, 3.55, 0.1], [-2.6, 1.3, -1.8, 2.2, 0.1], [18.9, 0.4, 21.5, 1.9], [-4.3, 0.2, -3.5, 1, 0.1], [21.6, 3, 22.3, 3.7, 0.1]]) block(0, ...b);
    for (const b of [[0.5, 0, 5.9, 1.15], [13.5, 1.35, 16.3, 2.65], [13.6, 0.85, 16.2, 1.4], [12.95, 1.75, 13.45, 2.25, 0.1], [16.35, 1.75, 16.85, 2.25, 0.1], [17.2, 0.2, 17.8, 0.8, 0.1]]) block(1, ...b);
    for (const b of [[12.6, 0.1, 15.7, 0.75], [15.7, 1.1, 17.5, 1.95], [14.95, 1.6, 15.55, 2.2, 0.1], [17.6, 3.6, 17.8, 3.8, 0.1], [12.2, 2.8, 12.9, 3.8, 0.1], [17.2, 4.6, 17.9, 5.2, 0.1]]) block(top, ...b);
  }

  // A walk on one floor, as points round the furniture (A*, then the corners that aren't needed go).
  across(f, x, z, tx, tz) {
    const grid = this.grids[f];
    const free = (i, j) => i >= 0 && j >= 0 && i < WIDE && j < DEEP && !grid[j * WIDE + i];
    const near = (px, pz) => {
      let best = null, least = 99;
      const a = Math.floor((px - LEFT) / CELL), c = Math.floor(pz / CELL);
      for (let j = c - 6; j <= c + 6; j++) for (let i = a - 6; i <= a + 6; i++) {
        const d = Math.hypot(LEFT + (i + 0.5) * CELL - px, (j + 0.5) * CELL - pz);
        if (d < least && free(i, j)) [least, best] = [d, [i, j]];
      }
      return best;
    };
    const straight = (a, b) => {
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 3);
      for (let k = 0; k <= n; k++) if (!free(Math.round(a[0] + ((b[0] - a[0]) * k) / n), Math.round(a[1] + ((b[1] - a[1]) * k) / n))) return false;
      return true;
    };
    const s = near(x, z), e = near(tx, tz);
    if (!s || !e) return [];
    const start = s[1] * WIDE + s[0], end = e[1] * WIDE + e[0];
    const cost = new Float32Array(WIDE * DEEP).fill(1e9), from = new Int32Array(WIDE * DEEP).fill(-1), open = [[0, start]];
    cost[start] = 0;
    while (open.length) {
      let m = 0;
      for (let k = 1; k < open.length; k++) if (open[k][0] < open[m][0]) m = k;
      const c = open.splice(m, 1)[0][1];
      if (c === end) break;
      const i = c % WIDE, j = Math.floor(c / WIDE);
      for (let q = -1; q < 2; q++) for (let p = -1; p < 2; p++) {
        if ((!p && !q) || !free(i + p, j + q) || (p && q && (!free(i + p, j) || !free(i, j + q)))) continue;
        const n = c + q * WIDE + p, v = cost[c] + (p && q ? 1.414 : 1);
        if (v < cost[n] - 1e-4) {
          cost[n] = v;
          from[n] = c;
          open.push([v + Math.hypot(i + p - e[0], j + q - e[1]), n]);
        }
      }
    }
    const cells = [];
    for (let c = end; c >= 0; c = from[c]) cells.unshift([c % WIDE, Math.floor(c / WIDE)]);
    const out = [cells[0]];
    for (let k = 0; k < cells.length - 1; ) {
      let n = cells.length - 1;
      while (n > k + 1 && !straight(cells[k], cells[n])) n--;
      out.push(cells[n]);
      k = n;
    }
    return out.map((c) => ({ x: LEFT + (c[0] + 0.5) * CELL, y: f * FLOOR, z: (c[1] + 0.5) * CELL }));
  }

  // The whole trip: across this floor, stairs or elevator, across the next. Points with `s` are on
  // the stairs; a point with `lift` is a ride to that floor.
  trip(p, to, by) {
    const f = Math.round(p.y / FLOOR), out = [];
    let { x, z } = p;
    if (x > 8.3 && x < 12 && z < 3) {
      out.push({ x: 8.55, z: 3.2, y: f * FLOOR, s: 1 });
      [x, z] = [8.55, 3.2];
    }
    const arrive = { x: to.x, y: to.f * FLOOR, z: to.z };
    if (f !== to.f && by === "lift") {
      out.push(...this.across(f, x, z, [7.3, 6.7, 7.9][p.id % 3], 3.15 + (Math.floor(p.id / 3) % 3) * 0.42), { lift: to.f });
      [x, z] = [7.3, 3.1];
    } else if (f !== to.f) {
      out.push(...this.across(f, x, z, 8.55, 3.2));
      for (let a = f; a !== to.f; a += to.f > a ? 1 : -1) out.push(...(to.f > a ? flight(a) : flight(a - 1).reverse()));
      out.push({ x: 8.55, z: 2.3, y: to.f * FLOOR, s: 1 }, { x: 8.55, z: 3.2, y: to.f * FLOOR, s: 1 });
      [x, z] = [8.55, 3.2];
    }
    out.push(...this.across(to.f, x, z, to.ax ?? to.x, to.az ?? to.z), arrive);
    return out;
  }
}

const flight = (f) =>
  [[8.55, 2.3, 0], [8.9, 2.3, 0], [11.1, 2.3, 1.6], [11.5, 2.3, 1.6], [11.5, 1.2, 1.6], [11.1, 1.2, 1.6], [8.9, 1.2, 3.2], [8.55, 1.2, 3.2]]
    .map(([x, z, y]) => ({ x, z, y: f * FLOOR + y, s: 1 }));
