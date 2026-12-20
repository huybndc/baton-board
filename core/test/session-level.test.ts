import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_LEVEL, type Meta, levelOf } from "../src/sessions.ts";

const meta: Record<string, Meta> = {
  brain: { agent: "copilot", cwd: "/", prompt: "", createdAt_ms: 0, level: 1 },
  lead: { agent: "claude", cwd: "/", prompt: "", createdAt_ms: 0, level: 2, openedBy: { agent: "Copilot", sessionId: "brain" } },
  worker: { agent: "antigravity", cwd: "/", prompt: "", createdAt_ms: 0, level: 3, openedBy: { agent: "Claude", sessionId: "lead" } },
  old: { agent: "codex", cwd: "/", prompt: "", createdAt_ms: 0 },
};

test("ba cấp: đầu não là cấp 1, tối đa 3 cấp", () => {
  assert.equal(MAX_LEVEL, 3);
  assert.equal(levelOf(null, meta), 1, "Huy hoặc không ký: cấp 1");
  assert.equal(levelOf({ agent: "Huy" }, meta), 1);
  assert.equal(levelOf({ agent: "Hàng đợi", note: "q1" }, meta), 1, "ký tên mà không có phiên cha: cấp 1");
  assert.equal(levelOf({ agent: "Copilot", sessionId: "brain" }, meta), 2);
  assert.equal(levelOf({ agent: "Claude", sessionId: "lead" }, meta), 3);
  assert.equal(levelOf({ agent: "agy", sessionId: "worker" }, meta), 4, "dưới cấp 3 là cấp 4, sẽ bị chặn");
});

test("đầu não ngoài Baton (id lạ) là cấp 1, phiên nó mở là cấp 2", () => {
  assert.equal(levelOf({ agent: "Claude Code", sessionId: "ngoai-baton" }, meta), 2);
});

test("phiên cũ chưa ghi cấp: tính lại từ chữ ký của nó", () => {
  assert.equal(levelOf({ agent: "x", sessionId: "old" }, meta), 2);
});

test("explicit head cuts hierarchy ancestry while retaining provenance", () => {
  const all = { ...meta, head: { ...meta.old, role: "head" as const, openedBy: { agent: "Claude", sessionId: "worker" } } };
  assert.equal(levelOf({ agent: "head", sessionId: "head" }, all), 2);
  assert.equal(levelOf({ agent: "head", sessionId: "head" }, { ...all, head: { ...all.head, level: 1 } }), 2);
});
