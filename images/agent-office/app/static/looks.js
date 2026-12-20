// How people look: the one place for the names of colors, hats, cuts, hair and skin, and for what a
// person looks like without a saved look. No three.js and no document, so Node can test all of it.
// The lists are the same as the ones in app/looks.py (a test compares them).

export const COLORS = { red: '#d9503f', blue: '#4b86cf', green: '#57a36c', yellow: '#e3b93a', purple: '#8f70d0', orange: '#ee9433', pink: '#e27fa8', cyan: '#45b3bd', clay: '#cf6d4c' };
export const HATS = { none: 'Nothing', cap: 'Cap', helmet: 'Helmet', glasses: 'Glasses', graduation: 'Graduation hat', beanie: 'Beanie', headphones: 'Headphones', crown: 'Crown', chef: 'Chef hat', bow: 'Bow' };
export const CUTS = { long: 'Long', bun: 'Bun', short: 'Short' };
export const HAIR = { brown: '#4a3021', black: '#2a2126', chestnut: '#8a5a2b', blond: '#d0a050', purple: '#6b4470', red: '#a84a2f' };
export const SKIN = { light: '#f6cfae', tan: '#dda57c', brown: '#b07550', dark: '#80513a' };

// The color of a name, or clay for one we don't know ('__proto__' included).
export const colorOf = (name) => (Object.hasOwn(COLORS, name) ? COLORS[name] : COLORS.clay);

// What a choice is called in the form: "Graduation hat" for a hat, else the word with a capital ("Chestnut").
export const labelOf = (name, list = null) => (list && typeof list[name] === 'string' && !list[name].startsWith('#') ? list[name] : name[0].toUpperCase() + name.slice(1));

export const hash = (text) => [...String(text)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

const known = (list, word) => typeof word === 'string' && Object.hasOwn(list, word);

// The jumpers and hats that an agent without its own gets by name (clay is only for sessions, none is no pick).
const COLOR_POOL = Object.keys(COLORS).filter((c) => c !== 'clay');
const HAT_POOL = Object.keys(HATS).filter((h) => h !== 'none');
const DEFAULT_LOOK = {
  scout: { color: 'blue', hat: 'cap' },
  builder: { color: 'orange', hat: 'helmet' },
  reviewer: { color: 'purple', hat: 'glasses' },
  tutor: { color: 'green', hat: 'graduation' },
};

// What somebody looks like: { color, hat, cut, hair, skin }, all words. The agent's own color and hat
// win over the defaults. A helper looks like its name, so the same agent always looks the same. A
// session looks like its own id, so two sessions look different.
// `saved` is a look somebody chose in the form: it wins as a whole. A word we don't know (a newer
// server) falls back to what this person would have without it.
export function look(who, agent = null, saved = null) {
  const isSession = who.parent === null;
  const name = who.role ?? who.name;
  const seed = isSession ? who.id : name;
  const own = agent ?? (who.name !== undefined ? who : null);
  const base = isSession ? { color: 'clay', hat: 'none' } : Object.hasOwn(DEFAULT_LOOK, name) ? DEFAULT_LOOK[name] : null;
  // The old hair number 0 to 5 gave the color (its place in HAIR) and the cut (number % 3: long, bun, short).
  const number = hash('hair' + seed) % 6;
  const fallback = {
    color: own?.color || base?.color || COLOR_POOL[hash(name) % COLOR_POOL.length],
    hat: own?.hat || base?.hat || HAT_POOL[hash(name + 'hat') % HAT_POOL.length],
    cut: Object.keys(CUTS)[number % 3],
    hair: Object.keys(HAIR)[number],
    skin: Object.keys(SKIN)[hash('skin' + seed) % 4],
  };
  if (!saved || typeof saved !== 'object') return fallback;
  const lists = { color: COLORS, hat: HATS, cut: CUTS, hair: HAIR, skin: SKIN };
  return Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, known(list, saved[key]) ? saved[key] : fallback[key]]));
}

// The same two looks? (The form saves nothing when it equals the default.)
export const sameLook = (a, b) => ['color', 'hat', 'cut', 'hair', 'skin'].every((key) => a[key] === b[key]);
