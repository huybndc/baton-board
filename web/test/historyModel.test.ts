import assert from "node:assert/strict";
import { test } from "node:test";
import { badgesOf, blocksOf, dayLabel, emptyFilters, groupByDay, importRows, listQuery, sizeLabel, spanLabel, splitSnippet, toggleAgent, whenLabel, type HistoryProgress } from "../src/lib/historyModel.ts";

const NOW = new Date(2026, 11, 4, 15, 0).getTime();
const at = (m: number, d: number, h = 10) => new Date(2026, m - 1, d, h, 0).getTime();

test("listQuery: only what is set, agents joined, relevance only with a search", () => {
  assert.equal(listQuery(emptyFilters()), "limit=50");
  const f = { ...toggleAgent(toggleAgent(emptyFilters(), "claude"), "codex"), q: " hạn mức ", project: "baton_old", days: 30 as const, edits: true, sort: "relevance" as const };
  assert.equal(new URLSearchParams(listQuery(f, 50)).get("agent"), "claude,codex");
  const p = new URLSearchParams(listQuery(f, 50));
  assert.deepEqual([p.get("q"), p.get("project"), p.get("days"), p.get("edits"), p.get("sort"), p.get("offset")], ["hạn mức", "baton_old", "30", "1", "relevance", "50"]);
  assert.equal(new URLSearchParams(listQuery({ ...emptyFilters(), sort: "relevance" })).get("sort"), null);
  assert.deepEqual(toggleAgent(toggleAgent(emptyFilters(), "codex"), "codex").agents, []);
});

test("splitSnippet turns the core's markers into plain parts (no HTML ever)", () => {
  assert.deepEqual(splitSnippet("…cấu hình \u0001tài\u0002 \u0001khoản\u0002 <b>x</b>"), [
    { text: "…cấu hình ", hit: false },
    { text: "tài", hit: true },
    { text: " ", hit: false },
    { text: "khoản", hit: true },
    { text: " <b>x</b>", hit: false },
  ]);
  assert.deepEqual(splitSnippet(""), []);
});

test("dayLabel and groupByDay follow the mockup's headings", () => {
  assert.equal(dayLabel(at(12, 4), NOW), "Hôm nay");
  assert.equal(dayLabel(at(12, 3), NOW), "Hôm qua");
  assert.equal(dayLabel(at(12, 1), NOW), "7 ngày qua");
  assert.equal(dayLabel(at(11, 27), NOW), "Tháng 11");
  assert.equal(dayLabel(new Date(2025, 5, 1).getTime(), NOW), "Tháng 6 2025");
  assert.equal(dayLabel(null, NOW), "Không rõ ngày");
  const g = groupByDay([{ updatedAt: at(12, 4) }, { updatedAt: at(12, 4, 9) }, { updatedAt: at(11, 27) }], NOW);
  assert.deepEqual(g.map((x) => [x.label, x.items.length]), [["Hôm nay", 2], ["Tháng 11", 1]]);
  assert.equal(whenLabel(at(12, 4, 14), NOW), "14:00");
  assert.equal(whenLabel(at(11, 27), NOW), "27/11");
});

test("badgesOf: backed-up and gone are told apart from still-there", () => {
  assert.deepEqual(badgesOf({ kind: "cli", gone: false, backedUp: false, partial: false }).map((b) => b.label), ["còn gốc"]);
  assert.deepEqual(badgesOf({ kind: "cli", gone: false, backedUp: true, partial: false }).map((b) => b.label), ["Đã sao lưu"]);
  assert.deepEqual(badgesOf({ kind: "cli", gone: true, backedUp: true, partial: false }).map((b) => b.label), ["CLI đã xoá gốc", "Đã sao lưu"]);
  assert.deepEqual(badgesOf({ kind: "cli", gone: false, backedUp: true, partial: true }).map((b) => b.label), ["chỉ một phần", "Đã sao lưu"]);
  assert.deepEqual(badgesOf({ kind: "baton", gone: false, backedUp: false, partial: false }), []);
});

test("blocksOf folds runs of tool calls and counts file edits", () => {
  const b = blocksOf([
    { role: "user", text: "a", at: 1 },
    { role: "tool", text: "", at: 2, tool: "Bash" },
    { role: "tool", text: "", at: 3, tool: "Edit" },
    { role: "tool", text: "", at: 4, tool: "apply_patch" },
    { role: "assistant", text: "xong", at: 5 },
    { role: "tool", text: "", at: 6, tool: "Read" },
  ]);
  assert.deepEqual(b.map((x) => x.k), ["user", "tools", "assistant", "tools"]);
  const t = b[1];
  assert.equal(t.k === "tools" && t.tools.length, 3);
  assert.equal(t.k === "tools" && t.edits, 2);
});

test("spanLabel and sizeLabel", () => {
  assert.equal(spanLabel(0, 28 * 60_000), "28 phút");
  assert.equal(spanLabel(0, 3 * 3600_000), "3 giờ");
  assert.equal(spanLabel(0, 10_000), null);
  assert.equal(spanLabel(null, 5), null);
  assert.equal(sizeLabel(321 * 1024 * 1024), "321 MB");
  assert.equal(sizeLabel(68 * 1024), "68 KB");
  assert.equal(sizeLabel(1.2 * 1024 ** 3), "1,2 GB");
});

test("importRows: running source shows n/total, finished shows count, partial agents are flagged", () => {
  const p: HistoryProgress = {
    state: "running",
    startedAt: 1,
    finishedAt: null,
    error: null,
    sources: [
      { agent: "claude", partial: false, files: 4, done: 4, bytes: 10, sessions: 3, roots: ["/c"] },
      { agent: "copilot", partial: false, files: 40, done: 25, bytes: 10, sessions: 20, roots: ["/p"] },
      { agent: "gemini", partial: true, files: 3, done: 3, bytes: 10, sessions: 3, roots: [] },
      { agent: "antigravity", partial: true, files: 5, done: 5, bytes: 1, sessions: 5, roots: [] },
      { agent: "codex", partial: false, files: 0, done: 0, bytes: 0, sessions: 0, roots: [] },
    ],
  };
  const r = Object.fromEntries(importRows(p).map((x) => [x.agent, x]));
  assert.deepEqual([r.claude.label, r.claude.pct, r.claude.tone], ["3 xong", 100, "ok"]);
  assert.deepEqual([r.copilot.label, r.copilot.pct, r.copilot.tone], ["25/40", 63, "plain"]);
  assert.deepEqual([r.gemini.label, r.gemini.tone], ["3 một phần", "warn"]);
  assert.equal(r.antigravity.label, "chỉ liệt kê");
  assert.deepEqual([r.codex.label, r.codex.tone], ["không có", "wait"]);
});
