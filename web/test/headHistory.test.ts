import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../src/lib/chatModel.ts";
import { headHistory, chatMessages, readHeadReply } from "../src/lib/headHistory.ts";

test("direct chat and mail appear once in time order, including repeated user text and streaming replies", () => {
  const chat = replay([
    { seq: 1, at: 10, t: "user", text: "kiểm" },
    { seq: 2, at: 20, t: "text", text: "được" },
    { seq: 3, at: 30, t: "user", text: "kiểm" },
    { seq: 4, at: 32, t: "tool_use", id: "a", name: "Read", input: {} },
    { seq: 5, at: 50, t: "text_delta", text: "đang đọc" },
  ]);
  const mail = [
    { id: 1, at: 31, author: "huy", text: "kiểm", deliveredAt: 31 },
    { id: 2, at: 40, author: "head", text: "hộp thư", deliveredAt: 40 },
  ] as const;
  const rows = headHistory(mail, chatMessages(chat));
  assert.deepEqual(rows.map(r => [r.author,r.at,r.text]), [
    ["huy",10,"kiểm"],["head",20,"được"],["huy",30,"kiểm"],["head",40,"hộp thư"],["head",50,"đang đọc"],
  ]);
  assert.equal(rows[2].deliveredAt, 31);
});

test("joins chat reply blocks across tools and live text; a pending user prompt is never a reply", () => {
  const chat = replay([
    { seq: 1, at: 1, t: "user", text: "Kiểm?" },
    { seq: 2, at: 2, t: "text", text: "Một" },
    { seq: 3, at: 3, t: "tool_use", id: "a", name: "Read", input: {} },
    { seq: 4, at: 4, t: "text_delta", text: "Hai" },
  ]);
  assert.equal(chatMessages(chat).at(-1)?.text, "Một\n\nHai");
  const rows = chatMessages({...chat, live: "", items: [...chat.items, {k: "user", text: "Tiếp?"}]});
  assert.equal(rows.findLast(row => row.author === "head")?.text, "Một");
});

test("head conversation groups steps by turn and keeps the newest unanswered message", async () => {
  const history = await readHeadReply(async () => ({
    view: { status: "ok", truncated: false, turns: [
      { at: "2026-12-14T00:00:00Z", rows: [
        { kind: "user", text: "Mở bài" }, { kind: "tool", text: "Read" }, { kind: "assistant", text: "Đã mở" },
      ] },
      { at: "2026-12-14T00:01:00Z", rows: [{ kind: "user", text: "Đọc tiếp" }] },
    ] }, older: null,
  }), true);
  assert.deepEqual(history.map(m => [m.author, m.text, m.steps]), [
    ["huy", "Mở bài", undefined], ["head", "Đã mở", ["Read"]], ["huy", "Đọc tiếp", undefined],
  ]);
  assert.equal(new Set(history.map(m => m.id)).size, 3);
});
