// A tiny stand-in for the parts of the GitHub API that github.mjs and writer.mjs use.
// Reads: the listing of the top folder and blobs, as before. Writes (stage 2): the Git data API
// on one branch, main: read the ref, a commit and a tree, make a tree and a commit, move the ref.
import http from "node:http";
import { createHash } from "node:crypto";

export const REPO = "someone/example-repo";
export const BRANCH = "main";

function sha(text) {
  return createHash("sha1").update(text).digest("hex");
}

/**
 * files: { name: text }. A name ending in "/" is a folder.
 * options: { status, redirectTo, failBlob (file name), entries (listing override),
 *            sizes ({name: size shown in the listing}) }
 *
 * The listing and the blobs follow the tip of main, so a commit made by the writer is what the
 * next read sees. Helpers for the write tests:
 *   text(name)            the file's text at the tip of main (undefined if it is not there)
 *   push(files)           the owner pushes: a new commit on main with these files changed
 *   beforeRefUpdate(fn)   runs fn once, just before the next ref update is answered
 *   failWrites(status)    answer every write (POST, PATCH) with this status
 *   protect()             main becomes a protected branch: the ref update answers 422, not a conflict
 *   loseRefAnswer()       the next ref update is made, but answered with a 502, as if the answer was lost
 *   writes                [{ method, path, auth, body }] for every write
 *   reads                 [{ path, auth }] for every read
 *   commits()             the commits on main, newest first: { sha, message, parents, body }
 */
export async function startFakeGitHub(files, options = {}) {
  const requests = [];
  const writes = [];
  const reads = [];
  const blobs = new Map(); // sha -> text
  const trees = new Map(); // sha -> [{ path, mode, type, sha }]
  const commitStore = new Map(); // sha -> { sha, tree, parents, message, body }
  const failShas = new Set();
  let tip = null;
  let hook = null;
  let writeFailure = null;
  let protectedBranch = false;
  let loseAnswer = false;
  let seq = 0;

  const blobOf = (name, text) => {
    const id = sha(name + "\n" + text);
    blobs.set(id, text);
    if (name === options.failBlob) failShas.add(id);
    return id;
  };
  const makeTree = (entries) => {
    const id = sha("tree " + JSON.stringify(entries) + "\n" + seq++);
    trees.set(id, entries);
    return id;
  };
  const makeCommit = (tree, parents, message, body = null) => {
    const id = sha(`commit ${tree} ${parents.join(",")} ${message} ${seq++}`);
    commitStore.set(id, { sha: id, tree, parents, message, body });
    return id;
  };

  const first = Object.entries(files).map(([name, text]) => (
    name.endsWith("/")
      ? { path: name.slice(0, -1), mode: "040000", type: "tree", sha: sha(name) }
      : { path: name, mode: "100644", type: "blob", sha: blobOf(name, text) }
  ));
  tip = makeCommit(makeTree(first), [], "first");

  const tipEntries = () => trees.get(commitStore.get(tip).tree);
  const listing = () => options.entries ?? tipEntries().map((e) => (
    e.type === "tree"
      ? { type: "dir", name: e.path, size: 0, sha: e.sha }
      : { type: "file", name: e.path, size: options.sizes?.[e.path] ?? Buffer.byteLength(blobs.get(e.sha)), sha: e.sha }
  ));

  function overlay(baseEntries, changes) {
    const out = baseEntries.map((e) => ({ ...e }));
    for (const c of changes) {
      const id = c.content !== undefined ? blobOf(c.path, c.content) : c.sha;
      const entry = { path: c.path, mode: c.mode, type: c.type, sha: id };
      const i = out.findIndex((e) => e.path === c.path);
      if (i >= 0) out[i] = entry;
      else out.push(entry);
    }
    return out;
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      requests.push(req.url);
      const raw = Buffer.concat(chunks).toString();
      let body;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; }
      const auth = req.headers.authorization ?? null;
      const reply = (status, json, type = "application/json") => {
        const text = typeof json === "string" || Buffer.isBuffer(json) ? json : JSON.stringify(json);
        res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(text) });
        res.end(text);
      };
      if (options.redirectTo) {
        res.writeHead(302, { Location: options.redirectTo, "Content-Length": 0 });
        return res.end();
      }
      if (options.status) return reply(options.status, "{}");
      const base = `/repos/${REPO}`;
      const url = req.url;
      if (req.method === "GET") {
        reads.push({ path: url, auth });
        if (url === `${base}/contents/`) return reply(200, listing());
        if (url.startsWith(`${base}/git/blobs/`)) {
          const id = url.slice(`${base}/git/blobs/`.length);
          if (failShas.has(id)) return reply(500, "{}");
          if (blobs.has(id)) return reply(200, blobs.get(id), "application/octet-stream");
        }
        if (url === `${base}/git/ref/heads/${BRANCH}`) {
          return reply(200, { ref: `refs/heads/${BRANCH}`, object: { type: "commit", sha: tip } });
        }
        if (url.startsWith(`${base}/git/commits/`)) {
          const c = commitStore.get(url.slice(`${base}/git/commits/`.length));
          if (c) return reply(200, { sha: c.sha, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })) });
        }
        if (url.startsWith(`${base}/git/trees/`)) {
          const id = url.slice(`${base}/git/trees/`.length);
          if (trees.has(id)) return reply(200, { sha: id, tree: trees.get(id), truncated: false });
        }
        return reply(404, "{}");
      }

      writes.push({ method: req.method, path: url, auth, body });
      if (writeFailure) return reply(writeFailure, "{}");
      if (req.method === "POST" && url === `${base}/git/trees`) {
        if (!body || !trees.has(body.base_tree) || !Array.isArray(body.tree)) return reply(422, { message: "bad tree" });
        return reply(201, { sha: makeTree(overlay(trees.get(body.base_tree), body.tree)) });
      }
      if (req.method === "POST" && url === `${base}/git/commits`) {
        if (!body || !trees.has(body.tree) || !Array.isArray(body.parents)) return reply(422, { message: "bad commit" });
        return reply(201, { sha: makeCommit(body.tree, body.parents, body.message, body) });
      }
      if (req.method === "PATCH" && url === `${base}/git/refs/heads/${BRANCH}`) {
        if (hook) {
          const fn = hook;
          hook = null;
          await fn();
        }
        if (protectedBranch) return reply(422, { message: `Protected branch update failed for refs/heads/${BRANCH}.` });
        const c = commitStore.get(body?.sha);
        if (!c) return reply(422, { message: "Object does not exist" });
        if (body.force === true) {
          tip = c.sha; // a real force-push; the tests check that it never happens
          return reply(200, { object: { sha: tip } });
        }
        if (!c.parents.includes(tip)) return reply(422, { message: "Update is not a fast forward" });
        tip = c.sha;
        if (loseAnswer) {
          loseAnswer = false;
          return reply(502, "{}");
        }
        return reply(200, { ref: `refs/heads/${BRANCH}`, object: { type: "commit", sha: tip } });
      }
      return reply(404, "{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    writes,
    reads,
    text(name) {
      const e = tipEntries().find((x) => x.path === name && x.type === "blob");
      return e ? blobs.get(e.sha) : undefined;
    },
    push(changed) {
      const tree = makeTree(overlay(tipEntries(), Object.entries(changed).map(([path, content]) => ({ path, mode: "100644", type: "blob", content }))));
      tip = makeCommit(tree, [tip], "the owner's push");
    },
    beforeRefUpdate(fn) { hook = fn; },
    failWrites(status) { writeFailure = status; },
    protect() { protectedBranch = true; },
    loseRefAnswer() { loseAnswer = true; },
    commits() {
      const out = [];
      for (let c = commitStore.get(tip); c; c = commitStore.get(c.parents[0])) out.push(c);
      return out;
    },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}
