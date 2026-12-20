// A finished turn with commands still running in the background is not "Đã xong" (Huy 5/12).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatStatus, withBackground } from "../src/lib/chatModel.ts";
import { statusMeta } from "../src/lib/sessionGroups.ts";

test("withBackground: an idle session with background commands counts as running", () => {
  assert.deepEqual(withBackground("idle", 2), { status: "running", background: 2 });
  assert.deepEqual(withBackground("idle", 0), { status: "idle", background: 0 });
  assert.deepEqual(withBackground("idle", undefined), { status: "idle", background: 0 });
});

test("withBackground: states that need Huy, or a turn still running, keep their own label", () => {
  for (const s of ["review", "quota", "error", "interrupted", "running"] as const) {
    assert.deepEqual(withBackground(s, 3), { status: s, background: 0 });
  }
});

test("chatStatus: a chat with background commands is not done", () => {
  assert.equal(chatStatus("idle", 1), "running");
  assert.equal(chatStatus("interrupted", 1), "interrupted");
  assert.equal(chatStatus("waiting", 1), "review");
});

test("statusMeta: the background label is its own", () => {
  assert.deepEqual(statusMeta({ status: "running", background: 2 }), { text: "Đang chạy nền", cls: "info" });
  assert.equal(statusMeta({ status: "running" }).text, "Đang chạy");
  assert.equal(statusMeta({ status: "idle", background: 0 }).text, "Đã xong");
});

test("C5 shows a stalled turn without hiding quota, approval or handoff", () => {
  assert.deepEqual(statusMeta({ status: "running", stalled: true }), { text: "Có thể treo", cls: "warn" });
  assert.equal(statusMeta({ status: "running", stalled: false }).text, "Đang chạy");
  assert.equal(statusMeta({ status: "running", stalled: true, handedOffTo: "next" }).text, "Đã bàn giao");
  assert.equal(statusMeta({ status: "review", stalled: true }).text, "Chờ duyệt");
  assert.equal(statusMeta({ status: "quota", stalled: true }).text, "Hết quota");
});
