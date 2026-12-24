// A tiny stand-in for the parts of the GitHub API that github.mjs uses.
import http from "node:http";
import { createHash } from "node:crypto";

export const REPO = "someone/example-repo";

function sha(text) {
  return createHash("sha1").update(text).digest("hex");
}

/**
 * files: { name: text }. A name ending in "/" is a folder.
 * options: { status, redirectTo, failBlob (file name), entries (listing override),
 *            sizes ({name: size shown in the listing}) }
 */
export async function startFakeGitHub(files, options = {}) {
  const requests = [];
  const blobs = new Map(); // sha -> text
  const failShas = new Set();
  const entries = options.entries ?? Object.entries(files).map(([name, text]) => {
    if (name.endsWith("/")) {
      return { type: "dir", name: name.slice(0, -1), size: 0, sha: sha(name) };
    }
    const id = sha(name + "\n" + text);
    blobs.set(id, text);
    if (name === options.failBlob) failShas.add(id);
    return { type: "file", name, size: options.sizes?.[name] ?? Buffer.byteLength(text), sha: id };
  });

  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const reply = (status, body, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    };
    if (options.redirectTo) {
      res.writeHead(302, { Location: options.redirectTo, "Content-Length": 0 });
      return res.end();
    }
    if (options.status) return reply(options.status, "{}");
    const listing = `/repos/${REPO}/contents/`;
    const blobPrefix = `/repos/${REPO}/git/blobs/`;
    if (req.url === listing) return reply(200, JSON.stringify(entries));
    if (req.url.startsWith(blobPrefix)) {
      const id = req.url.slice(blobPrefix.length);
      if (failShas.has(id)) return reply(500, "{}");
      if (blobs.has(id)) return reply(200, blobs.get(id), "application/octet-stream");
    }
    reply(404, "{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}
