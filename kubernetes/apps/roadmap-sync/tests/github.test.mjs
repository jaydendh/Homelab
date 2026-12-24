import { test } from "node:test";
import assert from "node:assert/strict";
import { readRoadmap, ReadError, REFUSED, NOT_FOUND, CANT_READ, TOO_BIG } from "../app/github.mjs";
import { startFakeGitHub, REPO } from "./fake-github.mjs";

const TOKEN = "fake-token-value-123";

async function withFake(files, options, fn) {
  const fake = await startFakeGitHub(files, options);
  try {
    return await fn(fake);
  } finally {
    await fake.close();
  }
}

async function failure(fake) {
  try {
    await readRoadmap({ api: fake.url, repo: REPO, token: TOKEN });
  } catch (e) {
    return e;
  }
  assert.fail("expected a ReadError");
}

test("round trip returns tasks of a.md and b.md, skipping other entries", async () => {
  const files = {
    "b.md": "# Two\n- [ ] second\n",
    "a.md": "# One\n- [x] first\n",
    "README.md": "- [ ] not a task here\n",
    "notes.txt": "- [ ] nope\n",
    "folder/": "",
    "empty.md": "no tasks\n",
  };
  await withFake(files, {}, async (fake) => {
    const result = await readRoadmap({ api: fake.url, repo: REPO, token: TOKEN });
    assert.deepEqual(result.files.map((f) => f.name), ["a.md", "b.md"]);
    assert.equal(result.files[0].tasks[0].title, "first");
    assert.equal(result.files[0].tasks[0].done, true);
    assert.equal(result.files[1].tasks[0].title, "second");
  });
});

for (const status of [401, 403]) {
  test(`status ${status} gives REFUSED`, async () => {
    await withFake({}, { status }, async (fake) => {
      const e = await failure(fake);
      assert.ok(e instanceof ReadError);
      assert.equal(e.reason, REFUSED);
    });
  });
}

test("404 gives NOT_FOUND", async () => {
  await withFake({}, { status: 404 }, async (fake) => {
    assert.equal((await failure(fake)).reason, NOT_FOUND);
  });
});

test("a 302 gives CANT_READ and is never followed", async () => {
  const target = await startFakeGitHub({});
  try {
    await withFake({}, { redirectTo: target.url + "/elsewhere" }, async (fake) => {
      assert.equal((await failure(fake)).reason, CANT_READ);
    });
    assert.deepEqual(target.requests, []);
  } finally {
    await target.close();
  }
});

test("one file failing halfway gives CANT_READ and no files", async () => {
  const files = { "a.md": "- [ ] one\n", "b.md": "- [ ] two\n", "c.md": "- [ ] three\n" };
  await withFake(files, { failBlob: "b.md" }, async (fake) => {
    const e = await failure(fake);
    assert.ok(e instanceof ReadError);
    assert.equal(e.reason, CANT_READ);
  });
});

test("51 eligible files give TOO_BIG", async () => {
  const files = {};
  for (let i = 0; i < 51; i++) files[`f${i}.md`] = "- [ ] x\n";
  await withFake(files, {}, async (fake) => {
    assert.equal((await failure(fake)).reason, TOO_BIG);
  });
});

test("50 eligible files are fine", async () => {
  const files = {};
  for (let i = 0; i < 50; i++) files[`f${i}.md`] = "- [ ] x\n";
  await withFake(files, {}, async (fake) => {
    const result = await readRoadmap({ api: fake.url, repo: REPO, token: TOKEN });
    assert.equal(result.files.length, 50);
  });
});

test("a file over 1 MiB gives TOO_BIG", async () => {
  await withFake({ "a.md": "- [ ] x\n" }, { sizes: { "a.md": 1024 * 1024 + 1 } }, async (fake) => {
    assert.equal((await failure(fake)).reason, TOO_BIG);
  });
});

test("a file whose real body is over 1 MiB gives TOO_BIG", async () => {
  // The listing lies about the size; the reader must still stop at the limit.
  const text = "- [ ] x\n" + "a".repeat(1024 * 1024);
  await withFake({ "a.md": text }, { sizes: { "a.md": 10 } }, async (fake) => {
    assert.equal((await failure(fake)).reason, TOO_BIG);
  });
});

test("the token appears in no error message", async () => {
  const cases = [{ status: 401 }, { status: 404 }, { status: 500 }, { redirectTo: "http://127.0.0.1:1/x" }];
  for (const options of cases) {
    await withFake({}, options, async (fake) => {
      const e = await failure(fake);
      assert.ok(!e.message.includes(TOKEN));
      assert.ok(!String(e.stack).includes(TOKEN));
    });
  }
  // A server that is not there at all.
  const e = await readRoadmap({ api: "http://127.0.0.1:1", repo: REPO, token: TOKEN }).catch((x) => x);
  assert.equal(e.reason, CANT_READ);
  assert.ok(!e.message.includes(TOKEN));
  assert.ok(!e.message.includes(REPO));
});

test("the requests are the listing, then one blob per file", async () => {
  await withFake({ "a.md": "- [ ] one\n" }, {}, async (fake) => {
    await readRoadmap({ api: fake.url, repo: REPO, token: TOKEN });
    assert.equal(fake.requests[0], `/repos/${REPO}/contents/`);
    assert.match(fake.requests[1], new RegExp(`^/repos/${REPO}/git/blobs/[0-9a-f]{40}$`));
    assert.equal(fake.requests.length, 2);
  });
});
