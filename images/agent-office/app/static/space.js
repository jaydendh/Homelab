// From the floor plan of scene.js (small pixels, flat) to places in the 3D building (metres).
// No document and no three.js here, so Node can test all of it.
//
// The building is a hillside of terraces: every row of rooms lies 2.4 m lower and 5 m further to the
// front than the row behind it, so nothing in front ever hides a room. Stairs in the hall join the rows.
// x goes to the right, y up, z to the front.

export const HALL = 22, ROOM = 68, WALK = 28, BAR = 13;          // the same numbers as in scene.js
export const U = 3.6 / 66;                                       // one small pixel in metres
export const DEEP = 3, STRIP = 5, DROP = 2.4;                    // a room, a room with its corridor, one row down
const ROW = ROOM + WALK;

// Where people stand in a kind of room: at `dy` in the plan they are `z` metres from the back wall.
const DEPTH = { files: [50, 0.88], meeting: [46, 0.82], coffee: [56, 1.75], you: [58, 2.45], servers: [54, 1.5] };
const AISLE = 2.52, SEAT = 1.7;                                  // in an office: the way past the desk, and the chair

export const columns = (plan) => Math.max(2, Math.floor((plan.width - HALL) / 62));   // the same sum as plan() in scene.js
export const rowsOf = (floor) => Math.round((floor.height - BAR) / ROW);

// Which terrace a row of a floor is, counted from the top of the building.
export function terrace(plan, floor, row) {
  let g = row;
  for (const f of plan.floors) { if (f === floor) break; g += rowsOf(f); }
  return g;
}
export const terraces = (plan) => plan.floors.reduce((sum, f) => sum + rowsOf(f), 0);

// Where a room starts: its back left corner on the floor.
export function corner(plan, room) {
  const floor = plan.floors.find((f) => f.machine === room.machine), g = terrace(plan, floor, Math.round((room.y - floor.y - BAR) / ROW));
  return { x: room.x * U, y: -g * DROP, z: g * STRIP };
}

// A point of the plan (somebody's feet) in the building.
export function place(plan, x, y) {
  const floor = plan.floors.findLast((f) => f.y < y) ?? plan.floors[0];   // the line between two floors belongs to the upper one: the end of its last corridor
  const local = y - floor.y - BAR, row = Math.max(0, Math.min(rowsOf(floor) - 1, Math.floor(local / ROW))), dy = local - row * ROW;
  const g = terrace(plan, floor, row), at = { x: x * U, y: -g * DROP, z: g * STRIP };
  if (dy >= ROOM) { at.z += DEEP + ((dy - ROOM) / WALK) * (STRIP - DEEP); return at; }                   // in the corridor
  if (x < HALL) {
    if (row === 0) at.z += dy < 34 ? 0.7 : 0.7 + ((dy - 34) / (ROOM - 34)) * (DEEP - 0.7);              // in front of the elevator
    else { at.z += (dy / ROOM) * DEEP; at.y += DROP * (1 - dy / ROOM); }                                 // on the stairs
    return at;
  }
  const room = plan.rooms.find((r) => r.machine === floor.machine && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
  if (room?.kind === 'office') {
    const seat = room.x + 18, door = room.x + room.width - 9;
    if (dy > 50.01 || x > door - 0.01) { at.z += AISLE + (Math.max(0, dy - 50) / (ROOM - 50)) * (DEEP - AISLE); return at; }
    const t = Math.max(0, Math.min(1, (x - seat) / (door - seat)));                                      // past the desk, then to the chair
    if (t > 0.25) { at.x = (seat + ((t - 0.25) / 0.75) * (door - seat)) * U; at.z += AISLE; } else { at.x = seat * U; at.z += SEAT + (t / 0.25) * (AISLE - SEAT); }
    return at;
  }
  const [spot, z] = room?.kind === 'lounge' ? LOUNGE[loungeAt(plan, room, x)] : DEPTH[room?.kind] ?? [50, 1.8];
  at.z += z + ((dy - spot) / (ROOM - spot)) * (DEEP - z);
  return at;
}

// Which furniture a lounge has, one entry per 66 small pixels (the tree is on the main floor): 0 a sofa, 1 the December tree, 2 beanbags.
const known = new WeakMap();   // plan -> month -> styles, so that a page open over New Year gets the tree (or loses it)
export function loungeStyles(plan, month = new Date().getMonth()) {
  if (known.get(plan)?.has(month)) return known.get(plan).get(month);
  const styles = new Map(), count = new Map(), main = plan.main ?? 'pc';
  const fixed = plan.rooms.find((r) => r.id.startsWith('lounge:') && r.machine === main)?.id;     // the tree stays in the lounge that never moves
  for (const r of plan.rooms) {
    if (r.kind !== 'lounge') continue;
    styles.set(r.id, Array.from({ length: Math.max(1, Math.round(r.width / 66)) }, () => {
      const n = count.get(r.machine) ?? 0;
      count.set(r.machine, n + 1);
      return r.machine === main ? ((fixed ? r.id === fixed : n === 0) ? (month === 11 ? 1 : 2) : n % 2 ? 0 : 2) : n % 2 ? 2 : 0;
    }));
  }
  if (!known.has(plan)) known.set(plan, new Map());
  known.get(plan).set(month, styles);
  return styles;
}
const LOUNGE = [[52, 1.16], [52, 2.4], [52, 1.72]];
const loungeAt = (plan, room, x) => { const all = loungeStyles(plan).get(room.id); return all[Math.max(0, Math.min(all.length - 1, Math.floor((x - room.x) / 66)))]; };
const roomAt = (plan, f) => plan.rooms.find((r) => f.x >= r.x && f.x < r.x + r.width && f.y >= r.y && f.y < r.y + r.height);

// How much higher than on an office chair somebody sits where they are, or null if they stand.
export function sits(plan, figure) {
  if (figure.moving) return null;
  if (figure.seated) return 0;
  if (figure.place === 'coffee') return 0.07;
  const room = roomAt(plan, figure);
  if (room?.kind !== 'lounge') return null;
  return [0.07, null, 0.02][loungeAt(plan, room, figure.x)];
}

// Which way somebody looks who stands still or sits, as an angle: 0 is to the front, positive to the right.
const FACING = { down: 0, up: Math.PI, left: -Math.PI / 2, right: Math.PI / 2 };
export function heading(plan, figure) {
  if (figure.seated) return (44 * Math.PI) / 180;
  if (figure.moving) return FACING[figure.facing] ?? 0;
  if (figure.place === 'coffee') {
    const room = roomAt(plan, figure);
    return room ? ((14 - 14 * Math.round((figure.x - room.x - 12) / 18)) * Math.PI) / 180 : 0;           // the three armchairs
  }
  if (figure.place === 'lounge') {
    const room = roomAt(plan, figure);
    if (room?.kind === 'lounge' && loungeAt(plan, room, figure.x) === 1) return ((figure.x - room.x) % 66 < 33 ? 1 : -1) * 2.6;   // they look at the tree
    return 0;
  }
  return FACING[figure.facing] ?? 0;
}

// How many columns make the offices biggest on a stage of this size. `rowsFor(cols)`: rows of the whole building.
export function bestColumns(width, height, rowsFor, tilt = 0.6) {
  let best = 2, size = 0;
  for (let cols = 2; cols <= 9; cols++) {
    const wide = HALL * U + cols * 3.6 + 0.8, high = rowsFor(cols) * (STRIP * Math.sin(tilt) + DROP * Math.cos(tilt)) + 1;
    const scale = Math.min(width / wide, height / high);
    if (scale > size * 1.02) { size = scale; best = cols; }
  }
  return best;
}
