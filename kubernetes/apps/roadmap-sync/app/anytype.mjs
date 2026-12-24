// Client for the Anytype API served by anytype-cli. Standard library only.
//
// Pinned from openapi-2025-11-08.yaml (anyproto/anytype-api). Every request
// carries `Anytype-Version: 2025-11-08` and `Authorization: Bearer <key>`.
// Lists are paginated: `?offset=&limit=` -> { data: [...], pagination: { has_more } }.
//
//   GET    /v1/spaces                          -> data: Space { id, name }
//   GET    /v1/spaces/{s}/properties           -> data: Property { id, key, name, format }
//   POST   /v1/spaces/{s}/properties           body { name, key?, format, tags?: [{ name, color }] }
//                                              -> 201 { property }
//          format: text number select multi_select date files checkbox url email phone objects
//   GET    /v1/spaces/{s}/types                -> data: Type { id, key, name, layout, properties: [Property] }
//   POST   /v1/spaces/{s}/types                body { name, plural_name, key?, layout, properties: [{ key, name, format }] }
//                                              -> 201 { type }   (layout: basic profile action note)
//   GET    /v1/spaces/{s}/types/{t}            -> { type } including properties (the list may omit them)
//   PATCH  /v1/spaces/{s}/types/{t}            body { properties: [{ key, name, format }] } -> { type }
//   GET    /v1/spaces/{s}/objects?type=<type key>   -> data: Object
//   POST   /v1/spaces/{s}/objects              body { type_key, name, body (Markdown), properties: [Link] }
//                                              -> 201 { object }
//   GET    /v1/spaces/{s}/objects/{o}          -> { object }; 404/410 when gone
//   PATCH  /v1/spaces/{s}/objects/{o}          body { name, markdown (Markdown), properties: [Link] } -> { object }
//   DELETE /v1/spaces/{s}/objects/{o}          archives the object -> { object }
//   POST   /v1/spaces/{s}/search               body { query, types: [type key] } -> data: Object
//
//   Object { id, name, archived, type: { key } | null, properties: [Value] }
//   Link (what we send), keyed by property key plus one value field by format:
//     { key, text } | { key, number } | { key, checkbox } | { key, date } | { key, select }
//     date accepts "2006-01-02" or RFC3339.
//   Value (what we read) is the same plus { id, name, format }; date comes back as RFC3339.
//   Errors: 401 bad key, 404/410 gone, 429 rate limit, 5xx.
import { TYPE, SYNC_PROPS, CLAUDE_PROPS, DONE, DONE_NAME, STATUS } from "./schema.mjs";

export const KEY_REFUSED = "Anytype refused the key";
export const CANT_REACH = "Anytype can't be reached";
export const NO_SPACE = "the Roadmap space was not found";
export const API = "Anytype gave an unexpected answer";
export const RATE_LIMITED = "Anytype asked to slow down";

export class AnytypeError extends Error {
  static KEY_REFUSED = KEY_REFUSED;
  static CANT_REACH = CANT_REACH;
  static NO_SPACE = NO_SPACE;
  static API = API;
  static RATE_LIMITED = RATE_LIMITED;
  constructor(reason) {
    super(reason);
    this.name = "AnytypeError";
    this.reason = reason;
  }
}

const VERSION = "2025-11-08";
const PAGE = 100;
const TRIES = 10; // per request, when Anytype answers 429
const DEFAULT_WAIT_MS = 1500;
const MAX_WAIT_MS = 30_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const snake = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const ROADMAP_ID = SYNC_PROPS[0].name; // the property that identifies a task
const [, FILE, , PLACE, , DONE_ON] = SYNC_PROPS.map((p) => p.name);
const [LIST] = CLAUDE_PROPS.map((p) => p.name);
const ALL_PROPS = [...SYNC_PROPS, ...CLAUDE_PROPS, { name: STATUS.allow, format: "checkbox" }];
const FORMAT_OF = new Map([...ALL_PROPS.map((p) => [p.name, p.format]), [DONE_NAME, "checkbox"]]);

// `sleep` (milliseconds) can be replaced, so tests stay fast.
export function makeClient({ base, key, sleep = pause }) {
  const root = base.replace(/\/+$/, "");
  const schemas = new Map(); // spaceId -> { typeKey, keys: Map<name, key> }

  // Returns { status, json }. Never puts the key or the URL in an error.
  // A 429 (rate limit) is waited out and retried, up to TRIES times, then RATE_LIMITED.
  async function raw(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(root + path, {
          method,
          headers: {
            "Anytype-Version": VERSION,
            Authorization: `Bearer ${key}`,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new AnytypeError(CANT_REACH);
      }
      if (res.status === 401) throw new AnytypeError(KEY_REFUSED);
      if (res.status === 429) {
        const seconds = Number(res.headers.get("retry-after"));
        const wait = res.headers.get("retry-after") !== null && Number.isFinite(seconds) && seconds >= 0
          ? Math.min(seconds * 1000, MAX_WAIT_MS)
          : DEFAULT_WAIT_MS;
        try { await res.arrayBuffer(); } catch { /* the body is not needed */ }
        if (attempt >= TRIES) throw new AnytypeError(RATE_LIMITED);
        await sleep(wait);
        continue;
      }
      let json = null;
      try { json = await res.json(); } catch { /* empty or not JSON */ }
      return { status: res.status, json };
    }
  }

  async function call(method, path, body, okStatuses = [200, 201]) {
    const { status, json } = await raw(method, path, body);
    if (!okStatuses.includes(status) || json === null) throw new AnytypeError(API);
    return json;
  }

  async function listAll(path) {
    const out = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let offset = 0; ; offset += PAGE) {
      const j = await call("GET", `${path}${sep}offset=${offset}&limit=${PAGE}`);
      if (!Array.isArray(j.data)) throw new AnytypeError(API);
      out.push(...j.data);
      if (!j.pagination?.has_more || j.data.length === 0) return out;
    }
  }

  async function searchAll(path, body) {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const j = await call("POST", `${path}?offset=${offset}&limit=${PAGE}`, body);
      if (!Array.isArray(j.data)) throw new AnytypeError(API);
      out.push(...j.data);
      if (!j.pagination?.has_more || j.data.length === 0) return out;
    }
  }

  const sp = (spaceId) => `/v1/spaces/${encodeURIComponent(spaceId)}`;

  async function findSpace(name) {
    const spaces = await listAll("/v1/spaces");
    const hit = spaces.find((s) => s.name === name);
    if (!hit?.id) throw new AnytypeError(NO_SPACE);
    return hit.id;
  }

  async function loadKeys(spaceId) {
    const props = await listAll(`${sp(spaceId)}/properties`);
    return new Map(props.map((p) => [p.name, p.key]));
  }

  async function ensureSchema(spaceId) {
    const keys = await loadKeys(spaceId);
    const links = [];
    for (const p of ALL_PROPS) {
      let k = keys.get(p.name);
      if (!k) {
        const body = { name: p.name, key: snake(p.name), format: p.format };
        if (p.options) body.tags = p.options.map((o) => ({ name: o, color: "grey" }));
        const j = await call("POST", `${sp(spaceId)}/properties`, body);
        k = j.property?.key;
        if (!k) throw new AnytypeError(API);
        keys.set(p.name, k);
      }
      links.push({ key: k, name: p.name, format: p.format });
    }
    const types = await listAll(`${sp(spaceId)}/types`);
    const type = types.find((t) => t.name === TYPE.name);
    let typeKey;
    if (!type) {
      const j = await call("POST", `${sp(spaceId)}/types`, {
        name: TYPE.name, plural_name: TYPE.plural, key: snake(TYPE.name), layout: TYPE.layout,
        // The status page's checkbox is used on a page, not on tasks.
        properties: links.filter((l) => l.name !== STATUS.allow),
      });
      typeKey = j.type?.key;
    } else {
      typeKey = type.key;
      // The list may leave out each type's properties, so read the one type
      // before changing it: a PATCH replaces the links, and the owner's own
      // links must survive.
      const tpath = `${sp(spaceId)}/types/${encodeURIComponent(type.id)}`;
      const full = (await call("GET", tpath)).type;
      if (!full) throw new AnytypeError(API);
      const existing = (full.properties ?? []).map((p) => ({ key: p.key, name: p.name, format: p.format }));
      const linked = new Set(existing.map((p) => p.key));
      const extra = links.filter((l) => l.name !== STATUS.allow && !linked.has(l.key));
      if (extra.length > 0) await call("PATCH", tpath, { properties: [...existing, ...extra] });
    }
    if (!typeKey) throw new AnytypeError(API);
    schemas.set(spaceId, { typeKey, keys });
  }

  async function schemaOf(spaceId) {
    if (!schemas.has(spaceId)) await ensureSchema(spaceId);
    return schemas.get(spaceId);
  }

  // A select comes back as an option ({ name, ... }); the fake and older answers may give the bare name.
  const optionName = (v) => (typeof v === "string" ? v : typeof v?.name === "string" ? v.name : null);

  const val = (obj, k) => (obj.properties ?? []).find((p) => p.key === k);

  // { name, body?, properties } for create; update renames body to markdown.
  function toRequest(keys, fields, markdownField, isUpdate) {
    const out = { properties: [] };
    for (const [name, value] of Object.entries(fields)) {
      if (name === "name") out.name = value;
      else if (name === "body") out[markdownField] = value;
      else if (name === DONE_NAME) out.properties.push({ key: DONE, checkbox: !!value });
      else {
        const format = FORMAT_OF.get(name);
        const k = keys.get(name);
        if (!format || !k) throw new AnytypeError(API);
        if (value === null || value === undefined) {
          // Only an update may clear a date; a create just leaves it out.
          if (format === "date" && isUpdate) out.properties.push({ key: k, date: null });
          continue;
        }
        out.properties.push({ key: k, [format]: value });
      }
    }
    return out;
  }

  async function listTasks(spaceId) {
    const { typeKey, keys } = await schemaOf(spaceId);
    const idKey = keys.get(ROADMAP_ID);
    const [fileKey, placeKey, doneOnKey, listKey] = [FILE, PLACE, DONE_ON, LIST].map((n) => keys.get(n));
    const objs = await listAll(`${sp(spaceId)}/objects?type=${encodeURIComponent(typeKey)}`);
    const tasks = new Map();
    for (const o of objs) {
      if (o.type && o.type.key !== typeKey) continue;
      tasks.set(o.id, {
        done: val(o, DONE)?.checkbox === true,
        archived: o.archived === true,
        rmId: val(o, idKey)?.text ?? "",
        name: typeof o.name === "string" ? o.name : "",
        list: optionName(val(o, listKey)?.select),
        // Only the YYYY-MM-DD part: the sync writes a calendar date, so no time zone is applied.
        doneOn: /^\d{4}-\d{2}-\d{2}/.test(val(o, doneOnKey)?.date ?? "") ? val(o, doneOnKey).date.slice(0, 10) : null,
        file: val(o, fileKey)?.text ?? "",
        place: typeof val(o, placeKey)?.number === "number" ? val(o, placeKey).number : null,
      });
    }
    return tasks;
  }

  async function getTask(spaceId, objectId) {
    const { status, json } = await raw("GET", `${sp(spaceId)}/objects/${encodeURIComponent(objectId)}`);
    if (status === 404 || status === 410) return { exists: false, archived: false, done: false };
    if (status !== 200 || !json?.object) throw new AnytypeError(API);
    const o = json.object;
    return { exists: true, archived: o.archived === true, done: val(o, DONE)?.checkbox === true };
  }

  async function createTask(spaceId, { id, fields }) {
    const { typeKey, keys } = await schemaOf(spaceId);
    const req = toRequest(keys, { ...fields, [ROADMAP_ID]: id }, "body", false);
    const j = await call("POST", `${sp(spaceId)}/objects`, { type_key: typeKey, ...req });
    if (!j.object?.id) throw new AnytypeError(API);
    return j.object.id;
  }

  async function updateTask(spaceId, objectId, fields) {
    const { keys } = await schemaOf(spaceId);
    await call("PATCH", `${sp(spaceId)}/objects/${encodeURIComponent(objectId)}`, toRequest(keys, fields, "markdown", true));
  }

  async function archiveTask(spaceId, objectId) {
    await call("DELETE", `${sp(spaceId)}/objects/${encodeURIComponent(objectId)}`);
  }

  async function findStatus(spaceId) {
    const hits = await searchAll(`${sp(spaceId)}/search`, { query: STATUS.name, types: ["page"] });
    return hits.find((o) => o.name === STATUS.name && o.archived !== true) ?? null;
  }

  async function readStatus(spaceId) {
    const o = await findStatus(spaceId);
    if (!o) return { objectId: null, allow: false };
    const keys = (await schemaOf(spaceId)).keys;
    return { objectId: o.id, allow: val(o, keys.get(STATUS.allow))?.checkbox === true };
  }

  // `objectId` (optional) is the page's id from an earlier run: search may lag
  // right after a page is made. Returns the page's id.
  async function writeStatus(spaceId, markdown, allow, objectId) {
    const { keys } = await schemaOf(spaceId);
    const properties = [{ key: keys.get(STATUS.allow), checkbox: !!allow }];
    if (objectId) {
      const { status, json } = await raw("PATCH", `${sp(spaceId)}/objects/${encodeURIComponent(objectId)}`, { markdown, properties });
      // A page in the Bin still answers 200, but with the object archived: make a new one.
      const binned = status === 200 && json?.object?.archived === true;
      if (status === 200 && !binned) return objectId;
      if (!binned && status !== 404 && status !== 410) throw new AnytypeError(API);
    }
    const o = await findStatus(spaceId);
    if (o) {
      await call("PATCH", `${sp(spaceId)}/objects/${encodeURIComponent(o.id)}`, { markdown, properties });
      return o.id;
    }
    const j = await call("POST", `${sp(spaceId)}/objects`, { type_key: "page", name: STATUS.name, body: markdown, properties });
    if (!j.object?.id) throw new AnytypeError(API);
    return j.object.id;
  }

  return { findSpace, ensureSchema, listTasks, getTask, createTask, updateTask, archiveTask, readStatus, writeStatus };
}
