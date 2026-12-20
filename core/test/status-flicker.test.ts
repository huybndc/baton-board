import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyScreen, stateOf } from "../src/screen.ts";

// Antigravity mid-turn with a step list and a queued message under the spinner (seen 27/11):
// the spinner sat 11 lines from the bottom, so a 6-line window flipped the card to idle.
const RULE = "─".repeat(80);
const agyBusyWithTodos = [
  "● Edited 6 files (tmux.ts, screen.ts, policy.ts, +3)",
  "● Ran (cd core && npm run typecheck && npm test) (ctrl+o to expand)",
  "⣾  1/5 steps · Designing the mockup layout directly against the tokens... 1m 30s",
  "  ⎿  ✓ Sửa core: lệnh slash, SSE và archive phiên",
  "     ● Viết test và kiểm tra core",
  "     ○ Commit core và nạp lại server live",
  "     ○ Tạo mockup UI khung chat và dọn phiên",
  "     ○ Cập nhật HANDOFF và báo cáo kết quả",
  "▸ Với cả chưa sắp xếp các khung chat theo thứ tự thời gian... (alt+m to send immediately)",
  RULE,
  ">",
  RULE,
  "  Press up to edit queued messages                         auto · Gemini 4 Neon · high",
].join("\n");

test("Antigravity spinner above a step list and queued message still reads as working", () => {
  assert.equal(stateOf(classifyScreen(agyBusyWithTodos)), "working");
});

test("the same screen after the turn (no spinner) reads as idle", () => {
  const done = agyBusyWithTodos.replace(/^⣾.*$/m, "● Done. 5/5 steps");
  assert.equal(stateOf(classifyScreen(done)), "idle");
});

test("Claude's question box waits for Huy, it is not a turn in flight", () => {
  const s = classifyScreen(["Bạn duyệt đến đâu?", "❯ 1. Cả thư mục", "  2. Chỉ phần Prompting", "Enter to select · ↑/↓ to navigate · Esc to cancel"].join("\n"));
  assert.deepEqual([s.attention, s.busy, s.interactiveMenu], ["approval", false, true]);
});

test("Copilot live footer identifies active turns without mistaking old output for a footer", () => {
  const screen = (footer: string) => ["● Output", RULE, "❯", RULE, footer].join("\n");
  for (const footer of [
    " ◉ Working · 80.2 KiB ctrl+c interrupt                         Claude Opus 5.5",
    " ◎ Waiting for model response · 17s · 30.4 KiB ctrl+c interrupt Claude Opus 5.5",
    " ◉ Running read_bash · 1m 40s · 22.3 KiB ctrl+c interrupt Claude Opus 5.5",
  ]) assert.equal(stateOf(classifyScreen(screen(footer))), "working");
  assert.equal(stateOf(classifyScreen(screen(" ← open sidebar · Interactive · Allow All · / commands"))), "idle");
  assert.equal(stateOf(classifyScreen(["I saw Working · ctrl+c interrupt in a log", "❯", " ← open sidebar · Interactive"].join("\n"))), "idle");
});

test("mutation: approval takes priority over a simultaneous busy flag", () => {
  const s = classifyScreen('Done');
  assert.equal(stateOf({ ...s, attention: "approval", busy: true }), "waiting");
  assert.equal(stateOf({ ...s, attention: "error", busy: true }), "working");
  assert.equal(stateOf({ ...s, attention: "quota", busy: false }), "idle");
});
