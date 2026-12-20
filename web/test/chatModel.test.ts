import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, emptyChat, messageTime, replay, toolLabel, withChatStatus, type ChatEvent } from "../src/lib/chatModel.ts";

const ev = (seq: number, e: Record<string, unknown>) => ({ seq, at: 0, ...e }) as ChatEvent;

test("chatModel: tool result attaches to its call, permission gets decided, streaming text clears", () => {
  const v = replay([
    ev(1, { t: "user", text: "chạy ls" }),
    ev(2, { t: "text_delta", text: "Đang" }),
    ev(3, { t: "text_delta", text: " chạy" }),
    ev(4, { t: "tool_use", id: "a", name: "Bash", input: { command: "ls" } }),
    ev(5, { t: "permission", reqId: "r", tool: "Bash", input: {}, toolUseId: "a" }),
    ev(6, { t: "permission_done", reqId: "r", allow: true }),
    ev(7, { t: "tool_result", id: "a", output: "x", isError: false }),
    ev(8, { t: "text", text: "xong" }),
    ev(9, { t: "turn_end", ok: true, costUsd: 0.01, result: "xong" }),
  ]);
  assert.equal(v.live, "");
  assert.deepEqual(v.items.map((i) => i.k), ["user", "tool", "permission", "text", "turn"]);
  const tool = v.items[1];
  assert.equal(tool.k === "tool" && tool.result?.output, "x");
  const perm = v.items[2];
  assert.equal(perm.k === "permission" && perm.decision, "allow");
});

test("chatModel: replayed or older seq is ignored; toolLabel picks the command", () => {
  const a = applyEvent(emptyChat(), ev(5, { t: "user", text: "a" }));
  assert.equal(applyEvent(a, ev(5, { t: "user", text: "a" })).items.length, 1);
  assert.equal(applyEvent(a, ev(3, { t: "user", text: "b" })).items.length, 1);
  assert.equal(toolLabel("Bash", { command: "echo hi\nmore" }), "echo hi");
  assert.equal(toolLabel("Foo", null), "Foo");
});

test("queue snapshots replace, never append, across reconnect and reset on an old core", () => {
  const a = withChatStatus(emptyChat(), {state:"working",queuedCount:2,queued:["a","b"]});
  assert.equal(a.queuedCount,2);
  const b = withChatStatus(a, {state:"waiting",queuedCount:1,queued:["b"]});
  assert.deepEqual(b.queued,["b"]);
  assert.equal(b.state,"waiting");
  const c = withChatStatus(b,{state:"idle"});
  assert.deepEqual(c.queued,[]);
  assert.equal(c.queuedCount,0);
});

test("messageTime uses local time for both sides, including midnight and a year boundary", () => {
  const sent = new Date(2026, 11, 31, 23, 59, 58);
  const reply = new Date(2027, 0, 1, 0, 5, 9);
  const view = replay([
    ev(1, { t: "user", at: sent.getTime(), text: "Bạn kiểm giúp tôi." }),
    ev(2, { t: "text", at: reply.getTime(), text: "Đã kiểm." }),
  ]);
  assert.deepEqual(view.items.map(item => messageTime(item.at)), [
    { label: "23:59", title: "31/12/2026 - 23:59:58", iso: sent.toISOString() },
    { label: "00:05", title: "01/01/2027 - 00:05:09", iso: reply.toISOString() },
  ]);
});

test("messageTime hides missing and invalid timestamps", () => {
  for (const at of [undefined, null, NaN, Infinity, 1e20]) {
    assert.equal(messageTime(at), null);
  }
});
