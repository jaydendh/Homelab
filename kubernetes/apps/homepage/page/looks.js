// How somebody looks: the choices, the look somebody has when nobody chose one, and what Jayden chose.
// The choices are the same as CHOICES in homepage.py; a test compares them.
export const CHOICES = {
  size: ["Slim", "Regular", "Broad"],
  top: ["Sweater", "Shirt and tie", "Blazer", "Hoodie"],
  cut: ["Short", "Long", "Bun", "Curly", "Bald"],
  face: ["Plain", "Glasses", "Beard", "Freckles"],
  hat: ["None", "Cap", "Beanie", "Headphones", "Bow"],
  tool: ["Nothing", "Mug", "Folder", "Tablet", "Backpack"],
};
export const COLORS = {
  coat: ["#2f4a6b", "#4f8f6a", "#c2673f", "#a34b67", "#d9a93f", "#e8e4da", "#3f7a86", "#6a5a94"],
  legs: ["#23262e", "#3a4256", "#4a3d52", "#6b5a48"],
  skin: ["#8a5a3c", "#c98d62", "#eebb94", "#f2cfae", "#6b4530", "#b97a50"],
  hair: ["#241a18", "#b4552e", "#d8b56a", "#6b6470", "#5d3a24", "#33231f"],
  hatc: ["#c2503f", "#2f7f8a", "#7a4fa3", "#e3b04b", "#23262e"],
};

const make = (size, top, coat, legs, skin, cut, hair, face, hat, hatc, tool) => ({ size, top, coat, legs, skin, cut, hair, face, hat, hatc, tool });
const FIRST = {
  "homelab/claude": make("Broad", "Blazer", "#2f4a6b", "#23262e", "#8a5a3c", "Short", "#241a18", "Beard", "None", "#c2503f", "Nothing"),
  "homelab/scout": make("Slim", "Hoodie", "#4f8f6a", "#3a4256", "#eebb94", "Curly", "#b4552e", "Freckles", "None", "#e3b04b", "Backpack"),
  "homelab/builder": make("Regular", "Hoodie", "#c2673f", "#2c3140", "#c98d62", "Short", "#33231f", "Plain", "Headphones", "#23262e", "Nothing"),
  "homelab/reviewer": make("Regular", "Shirt and tie", "#e8e4da", "#4a3d52", "#f2cfae", "Bun", "#6b6470", "Glasses", "None", "#7a4fa3", "Folder"),
  "homelab/tutor": make("Regular", "Sweater", "#a34b67", "#2c3140", "#b97a50", "Long", "#2a1d22", "Plain", "None", "#e3b04b", "Mug"),
  "setlist/setlist-bot": make("Slim", "Sweater", "#d9a93f", "#34506e", "#f0c6a0", "Short", "#d8b56a", "Plain", "Beanie", "#2f7f8a", "Tablet"),
};

// The same name always gives the same look, on every device.
const hash = (text) => {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  h ^= h >>> 15;
  return Math.imul(h, 2246822519) >>> 0;
};
export function defaultLook(key, title) {
  const look = { name: [...title].slice(0, 18).join(""), ...FIRST[key] };
  if (FIRST[key]) return look;
  for (const [k, options] of Object.entries({ ...CHOICES, ...COLORS })) look[k] = options[hash(key + k) % options.length];
  if (hash(key) % 3) look.hat = "None"; // most people wear nothing on their head
  return look;
}

// The colour of every player, by office: first, second, third, as in a game for eight
export const PLAYERS = ["#f2564b", "#3f8ff0", "#f6b92f", "#3fb868", "#f58a3c", "#2fb3c8", "#ec6fb0", "#8c6be0"];

export function randomLook(name, random = Math.random) {
  const look = { name };
  for (const [k, options] of Object.entries({ ...CHOICES, ...COLORS })) look[k] = options[Math.floor(random() * options.length)];
  return look;
}

const isLook = (look) =>
  look && typeof look === "object" && typeof look.name === "string" && look.name.trim() !== "" && look.name.length <= 18 &&
  Object.entries(CHOICES).every(([k, o]) => o.includes(look[k])) &&
  Object.keys(COLORS).every((k) => /^#[0-9a-f]{6}$/i.test(look[k]));

// The looks this browser knows. The program keeps them only in memory, so every browser has a copy
// and gives back what the program does not have. The newest change wins.
export class Wardrobe {
  constructor(store, send) {
    this.store = store;
    this.send = send;
    this.saved = {};
    try {
      for (const [key, s] of Object.entries(JSON.parse(store.getItem("office-looks-2")) ?? {})) if (Number.isInteger(s?.at) && (s.look === null || isLook(s.look))) this.saved[key] = { look: s.look, at: s.at };
    } catch { /* nothing saved, or the browser does not allow it */ }
  }

  keep() {
    try { this.store.setItem("office-looks-2", JSON.stringify(this.saved)); } catch { /* it still counts until the page closes */ }
  }

  // The program's looks came in. Returns the keys that changed here.
  merge(theirs) {
    const changed = [];
    for (const [key, s] of Object.entries(theirs)) {
      if ((this.saved[key]?.at ?? -1) >= s.at) continue;
      this.saved[key] = s;
      changed.push(key);
    }
    for (const [key, s] of Object.entries(this.saved)) if (s.at > (theirs[key]?.at ?? -1)) this.send({ key, look: s.look, at: s.at });
    if (changed.length) this.keep();
    return changed;
  }

  // null goes back to the default look
  set(key, look, at = Date.now()) {
    this.saved[key] = { look: look && { ...look }, at: Math.max(at, (this.saved[key]?.at ?? 0) + 1) };
    this.keep();
  }

  get(key, title) {
    return { ...(this.saved[key]?.look ?? defaultLook(key, title)) };
  }
}
