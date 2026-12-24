// An in-memory stand-in for the Anytype API (2025-11-08), serving exactly the
// endpoints that app/anytype.mjs uses. Test data only; the key is a fake.
import http from "node:http";

export const FAKE_KEY = "fake-key-for-tests";
export const SPACE_ID = "space-roadmap";

const snake = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

export async function startFakeAnytype(options = {}) {
  const key = options.key ?? FAKE_KEY;
  const spaces = options.spaces ?? [{ id: SPACE_ID, name: "Roadmap" }];
  const objects = new Map();
  const types = new Map(); // key -> type
  const props = new Map(); // key -> property
  const requests = []; // { method, path, headers, body }
  const calls = { createProperty: 0, createType: 0, updateType: 0 };
  const gone = options.goneStatus ?? 404; // what an unknown object answers
  let getFailure = null;
  let seq = 0;
  let creates = 0;
  let createLimit = Infinity;
  let dropResponses = 0; // creates that are saved, then answered with a 500
  let writeLimit = Infinity; // writes answered per window; more get a 429
  let windowWrites = 0;
  let retryAfter = null; // seconds, sent with every 429

  // Built-in on the action layout.
  props.set("done", { object: "property", id: "prop-done", key: "done", name: "Done", format: "checkbox" });

  const page = (items, url) => {
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const data = items.slice(offset, offset + limit);
    return { data, pagination: { total: items.length, offset, limit, has_more: offset + limit < items.length } };
  };

  const withValue = (link) => {
    const p = props.get(link.key);
    const out = { object: "property", id: p?.id, key: link.key, name: p?.name, format: p?.format };
    for (const f of ["text", "number", "checkbox", "date", "select"]) if (f in link) out[f] = link[f];
    return out;
  };

  const setProps = (obj, links = []) => {
    for (const link of links) {
      const i = obj.properties.findIndex((p) => p.key === link.key);
      if ("date" in link && link.date === null) {
        if (i >= 0) obj.properties.splice(i, 1);
        continue;
      }
      const v = withValue(link);
      if (i >= 0) obj.properties[i] = v;
      else obj.properties.push(v);
    }
  };

  const view = (o) => ({ ...o, type: types.get(o.type_key) ?? null });

  async function route(method, url, body, send) {
    const p = url.pathname;
    let m;
    if (method === "GET" && p === "/v1/spaces") return send(200, page(spaces, url));
    if (!(m = p.match(/^\/v1\/spaces\/([^/]+)\/(objects|properties|types|search)(?:\/([^/]+))?$/))) return send(404, {});
    const [, , coll, id] = m;
    if (!spaces.some((s) => s.id === m[1])) return send(404, {});

    if (coll === "properties") {
      if (method === "GET" && !id) return send(200, page([...props.values()], url));
      if (method === "POST" && !id) {
        calls.createProperty++;
        // opaqueKeys: the server picks its own key, ignoring the requested one.
        const k = options.opaqueKeys ? `k${++seq}x` : snake(body.key ?? body.name);
        const prop = { object: "property", id: `prop-${++seq}`, key: k, name: body.name, format: body.format };
        if (body.tags) prop.tags = body.tags;
        props.set(k, prop);
        return send(201, { property: prop });
      }
    }
    if (coll === "types") {
      if (method === "GET" && !id) {
        // The list leaves out each type's properties; only GET one type has them.
        return send(200, page([...types.values()].map(({ properties, ...t }) => t), url));
      }
      if (method === "GET" && id) {
        const t = [...types.values()].find((x) => x.id === id);
        return t ? send(200, { type: t }) : send(404, {});
      }
      if (method === "POST" && !id) {
        calls.createType++;
        const t = { object: "type", id: `type-${++seq}`, key: snake(body.key ?? body.name), name: body.name,
          plural_name: body.plural_name, layout: body.layout,
          properties: (body.properties ?? []).map((l) => props.get(l.key)) };
        types.set(t.key, t);
        return send(201, { type: t });
      }
      if (method === "PATCH" && id) {
        const t = [...types.values()].find((x) => x.id === id);
        if (!t) return send(404, {});
        calls.updateType++;
        t.properties = (body.properties ?? []).map((l) => props.get(l.key));
        return send(200, { type: t });
      }
    }
    if (coll === "search" && method === "POST") {
      const hits = [...objects.values()].filter((o) =>
        (!body.types || body.types.includes(o.type_key)) && (!body.query || o.name.includes(body.query)));
      return send(200, page(hits.map(view), url));
    }
    if (coll === "objects") {
      if (method === "GET" && !id) {
        const t = url.searchParams.get("type");
        return send(200, page([...objects.values()].filter((o) => !t || o.type_key === t).map(view), url));
      }
      if (method === "POST" && !id) {
        if (creates >= createLimit) return send(500, {});
        creates++;
        const o = { object: "object", id: `obj-${++seq}`, name: body.name ?? "", archived: false,
          type_key: body.type_key, markdown: body.body ?? "", properties: [] };
        setProps(o, body.properties);
        objects.set(o.id, o);
        if (dropResponses > 0) { dropResponses--; return send(500, {}); }
        return send(201, { object: view(o) });
      }
      if (id) {
        const o = objects.get(id);
        if (method === "GET" && getFailure) return send(getFailure, {});
        if (!o) return send(gone, {});
        if (method === "GET") return send(200, { object: view(o) });
        if (method === "DELETE") { o.archived = true; return send(200, { object: view(o) }); }
        if (method === "PATCH") {
          if ("name" in body) o.name = body.name;
          if ("markdown" in body) o.markdown = body.markdown;
          setProps(o, body.properties);
          return send(200, { object: view(o) });
        }
      }
    }
    return send(404, {});
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const url = new URL(req.url, "http://fake");
      const raw = Buffer.concat(chunks).toString();
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, path: url.pathname, headers: req.headers, body });
      const send = (status, json) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (req.headers.authorization !== `Bearer ${key}`) return send(401, { message: "unauthorized" });
      if (req.headers["anytype-version"] !== "2025-11-08") return send(400, { message: "bad version" });
      // A write is a create, update or archive of an object (not a search).
      const isWrite = req.method !== "GET" && !url.pathname.endsWith("/search");
      if (isWrite && /\/objects(\/|$)/.test(url.pathname)) {
        if (windowWrites >= writeLimit) {
          res.writeHead(429, { "content-type": "application/json", ...(retryAfter === null ? {} : { "retry-after": String(retryAfter) }) });
          return res.end(JSON.stringify({ message: "slow down" }));
        }
        windowWrites++;
      }
      try { await route(req.method, url, body, send); } catch { send(500, {}); }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    key, spaceId: spaces[0].id,
    objects, types, props, requests, calls,
    failGets(status) { getFailure = status; },
    saveThenFail(n) { dropResponses = n; },
    // Answer 429 once `n` writes have been made in the current window.
    limitWrites(n, { retryAfterSeconds = null } = {}) { writeLimit = n; windowWrites = 0; retryAfter = retryAfterSeconds; },
    resetWindow() { windowWrites = 0; },
    failCreateAfter(n) { createLimit = creates + n; },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
