import { test } from "node:test";
import assert from "node:assert/strict";
import { detailTabs, detailTitle, detailPath } from "../src/lib/detailTabs.ts";
import type { Session } from "../src/fixtures/data.ts";
const s = (uid: string, parent?: string, role?: "head"): Session => ({
  uid,
  agent: "codex",
  dir: "baton_old",
  summary: "Baton - Điều phối",
  status: "idle",
  since: "",
  lines: [],
  role,
  openedBy: parent ? { agent: "Codex", sessionId: parent } : null,
});
const all = [
  s("child", "head"),
  s("other", undefined, "head"),
  s("head", undefined, "head"),
  s("chat:grandchild", "child"),
  s("loose"),
  s("chat:loose2"),
];
test("head first, all descendants including finished dialogs; excludes other heads even same repo", () => {
  const g = detailTabs("chat:grandchild", all, []);
  assert.deepEqual(
    g.sessions.map((x) => x.uid),
    ["head", "child", "chat:grandchild"],
  );
  assert.equal(g.headUid, "head");
  assert.deepEqual(
    detailTabs("other", all, []).sessions.map((x) => x.uid),
    ["other"],
  );
});
test("loose sessions only; missing current gives no tabs", () => {
  assert.deepEqual(
    detailTabs("loose", all, []).sessions.map((x) => x.uid),
    ["loose", "chat:loose2"],
  );
  assert.equal(detailTabs("loose", [s("loose")], []).sessions.length, 1);
  assert.deepEqual(detailTabs("gone", all, []).sessions, []);
});
test("external conductor and chat head IDs use same membership as tree", () => {
  assert.equal(detailTabs("a", [s("a", "external")], []).groupKey, "external");
  assert.deepEqual(
    detailTabs("a", [s("a", "external"), s("b", "external"), s("c")], []).sessions.map((x) => x.uid),
    ["a", "b"],
  );
  assert.equal(detailPath("chat:h"), "/chat/h");
  assert.equal(detailPath("a", "terminal"), "/session/a?tab=terminal");
  assert.equal(detailTabs("c", [s("chat:h", undefined, "head"), s("c", "h")], []).headUid, "chat:h");
});
test("titles preserve project and context instead of only Điều phối", () => {
  assert.equal(detailTitle({ ...s("w"), rawCwd: "/home/dev/projects/baton_old.worktrees/tab-test" }), "Baton - Điều phối");
  assert.equal(detailTitle(s("h")), "Baton - Điều phối");
  assert.equal(detailTitle({ ...s("h"), dir: "Recipe", summary: "Điều phối" }), "Recipe - Điều phối");
});
