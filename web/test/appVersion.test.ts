import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clearComposerStash, entryScript, newerBuild, readComposerStash, stashComposer, versionLabel } from "../src/lib/appVersion.ts";

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
};

describe("appVersion", () => {
  it("reads the built bundle's name and ignores the dev entry", () => {
    assert.equal(entryScript('<script type="module" crossorigin src="/assets/index-Ab_1.js"></script>'), "/assets/index-Ab_1.js");
    assert.equal(entryScript('<script type="module" src="/src/main.tsx"></script>'), null);
    assert.equal(entryScript("<html>502</html>"), null);
  });

  it("tells only about a different build that was not put off", () => {
    assert.equal(newerBuild("/a.js", "/b.js", null), "/b.js");
    assert.equal(newerBuild("/a.js", "/a.js", null), null);
    assert.equal(newerBuild("/a.js", "/b.js", "/b.js"), null);
    assert.equal(newerBuild("/a.js", "/c.js", "/b.js"), "/c.js");
    assert.equal(newerBuild(null, "/b.js", null), null);
    assert.equal(newerBuild("/a.js", null, null), null);
  });

  it("gives typed text back once, to the same page, within a minute", () => {
    const store = memory();
    stashComposer("/session/a", "chạy lại test", 1000, store);
    assert.equal(readComposerStash("/session/b", 2000, store), "");
    assert.equal(readComposerStash("/session/a", 2000, store), "chạy lại test");
    assert.equal(readComposerStash("/session/a", 62_000, store), "");
    clearComposerStash(store);
    assert.equal(readComposerStash("/session/a", 2000, store), "");
  });

  it("survives blocked storage", () => {
    const blocked = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
    assert.doesNotThrow(() => stashComposer("/s", "x", 1, blocked));
    assert.equal(readComposerStash("/s", 1, blocked), "");
    assert.doesNotThrow(() => clearComposerStash(blocked));
  });
});

describe("versionLabel", () => {
  it("ghi ngày/tháng và giờ phút, bỏ số 0 ở đầu ngày tháng", () => {
    assert.equal(versionLabel(new Date(2026, 11, 4, 7, 5).toISOString()), "Bản 4/12 - 07:05");
    assert.equal(versionLabel("không phải ngày"), null);
  });
});
