// Reads the roadmap's current state from GitHub: the listing of the top folder, then each
// eligible file. No history. Errors carry only a fixed reason, never the key, the repository's
// name or any text from the roadmap.
import { parseTasks, SKIPPED } from "./tasks.mjs";

export const REFUSED = "GitHub refused the key";
export const NOT_FOUND = "the roadmap was not found";
export const CANT_READ = "GitHub can't be read";
export const TOO_BIG = "the roadmap is bigger than the limits";

const TIMEOUT_MS = 10_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LISTING_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 50;
const SHA = /^[0-9a-fA-F]{40,64}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class ReadError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ReadError";
    this.reason = reason;
  }
}

// Reads at most `limit` bytes of the body; more than that is TOO_BIG.
async function readBody(response, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) {
      await response.body.cancel().catch(() => {});
      throw new ReadError(TOO_BIG);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function get(url, token, accept, limit) {
  let response;
  try {
    response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: "Bearer " + token,
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "roadmap-sync",
      },
    });
  } catch {
    throw new ReadError(CANT_READ);
  }
  if (response.status === 401 || response.status === 403) throw new ReadError(REFUSED);
  if (response.status === 404) throw new ReadError(NOT_FOUND);
  if (response.status !== 200) throw new ReadError(CANT_READ);
  try {
    return await readBody(response, limit);
  } catch (e) {
    if (e instanceof ReadError) throw e;
    throw new ReadError(CANT_READ);
  }
}

// The roadmap's files in a listing, as [{ name, sha }] in name order.
function eligible(entries) {
  if (!Array.isArray(entries)) throw new ReadError(CANT_READ);
  const files = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || entry.type !== "file") continue;
    const { name, size, sha } = entry;
    if (typeof name !== "string" || !name.toLowerCase().endsWith(".md")) continue;
    if (SKIPPED.has(name.toLowerCase())) continue;
    if (!Number.isInteger(size)) throw new ReadError(CANT_READ);
    if (size > MAX_FILE_BYTES) throw new ReadError(TOO_BIG);
    if (typeof sha !== "string" || !SHA.test(sha)) throw new ReadError(CANT_READ); // goes into an address
    files.push({ name, sha: sha.toLowerCase() });
  }
  if (files.length > MAX_FILES) throw new ReadError(TOO_BIG);
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function readRoadmap({ api, repo, token }) {
  if (!REPO.test(repo)) throw new ReadError(CANT_READ);
  const base = `${api}/repos/${repo}`;
  const listing = await get(`${base}/contents/`, token, "application/vnd.github+json", MAX_LISTING_BYTES);
  let entries;
  try {
    entries = JSON.parse(listing.toString("utf8"));
  } catch {
    throw new ReadError(CANT_READ);
  }
  const result = [];
  for (const { name, sha } of eligible(entries)) {
    const data = await get(`${base}/git/blobs/${sha}`, token, "application/vnd.github.raw+json", MAX_FILE_BYTES);
    const text = new TextDecoder("utf-8").decode(data).replace(/^﻿/, "");
    const tasks = parseTasks(text);
    // The blob's sha goes with the tasks, so the writer can tell if the file changed since.
    if (tasks.length > 0) result.push({ name, sha, tasks });
  }
  return { files: result };
}
