import assert from "node:assert/strict";
import { test } from "node:test";
import { allQuotaBlocked, batchAlerts, digestInterval, sessionAlert, terminalAlert, type Alert, type PushState } from "../src/ntfyAlerts.ts";
import { parseReplyChoice } from "../src/prompt.ts";

delete process.env.BATON_NTFY_DIGEST_MIN;
const empty: PushState = { active: {} };
const interval = 90 * 60_000;
const approval = sessionAlert("approval", "a", false, "secret");
const q = (id: string) => sessionAlert("question", id, true, "secret");
const row = { id: "a", live: true, archived: false, tail: ["Waiting for your approval"], attention: "approval" as const };

test("quota must block every login, never a standby, expired, missing reading or an available login", () => {
  assert.equal(allQuotaBlocked([]), false);
  for (const c of ["no-folder", "standby", "past-expiry", "no-reading", "logged-out", null] as const) {
    assert.equal(allQuotaBlocked(["quota-hit", c]), false);
  }
  for (const c of ["quota-hit", "over-threshold", "over-threshold-stale"] as const) {
    assert.equal(allQuotaBlocked([c]), true);
  }
  assert.equal(allQuotaBlocked(["quota-hit", "over-threshold", "over-threshold-stale"]), true);
});

test("ignore ordinary work, model and trust menus, quota, archived and transferred sessions", () => {
  for (const attention of [null, "quota"] as const) {
    assert.equal(terminalAlert({ ...row, attention, tail: ["Done"] }, null, 0), null);
  }
  assert.equal(terminalAlert({ ...row, attention: "quota" }, null, 0), null);
  assert.equal(terminalAlert({ ...row, handedOffTo: "b" }, null, 0), null);
  assert.equal(terminalAlert({ ...row, archived: true }, null, 0), null);
  for (const text of ["Select a model", "Trust this folder?", "Select effort", "Enter to confirm"]) {
    assert.equal(terminalAlert({ ...row, tail: [text] }, null, 0), null);
  }
  assert.equal(terminalAlert(row, null, 0)?.group, "approval");
  assert.equal(terminalAlert({ ...row, attention: "error" }, null, 0)?.group, "error");
});

test("only new abnormal exits are errors, and exit after error is still the same problem", () => {
  const exit = { cause: "agent-exited", at_ms: 10, detectedAt_ms: 11, exitStatus: 1 } as const;
  const ended = { ...row, live: false, ended: exit };
  assert.deepEqual(terminalAlert(ended, null, 10), terminalAlert({ ...row, attention: "error" }, null, 0));
  assert.equal(terminalAlert(ended, null, 11), null);
  assert.equal(terminalAlert({ ...ended, ended: { ...exit, at_ms: null } }, null, 12), null);
  assert.equal(terminalAlert({ ...ended, ended: { ...exit, exitStatus: 0 } }, null, 0), null);
  assert.equal(terminalAlert({ ...ended, ended: { ...exit, cause: "closed" } }, null, 0), null);
  assert.equal(terminalAlert({ ...ended, ended: null }, null, 0), null);
});

test("distinguish permissions from questions, cursor movement does not change request identity", () => {
  const box = (text: string) => parseReplyChoice("────────────\n" + text + "\n❯ 1. Yes\n  2. No")!;
  const cmd = box("Bash command\ncat /tmp/secret\nDo you want to proceed?");
  const ask = box("Chọn cách nào?");
  const a = terminalAlert(row, cmd, 0)!;
  assert.equal(a.group, "approval");
  assert.equal(terminalAlert(row, ask, 0)?.group, "question");
  assert.equal(terminalAlert(row, { ...ask, question: "Chọn", header: "Bản" }, 0)?.group, "question");
  assert.equal(terminalAlert(row, { ...ask, question: "Chọn", otherIndex: 1 }, 0)?.group, "question");
  assert.equal(terminalAlert(row, { ...ask, options: [] }, 0)?.group, "approval");
  assert.deepEqual(terminalAlert(row, { ...cmd, selected: 1 }, 0), a);
  assert.notEqual(terminalAlert(row, box("Do you want to run ls?"), 0)?.key, a.key);
  assert.notEqual(terminalAlert(row, { ...cmd, options: [] }, 0)?.key, a.key);
  assert.doesNotMatch(JSON.stringify(a), /secret|cat |tmp/);
  assert.equal(a.path, "/session/a?tab=terminal");
  assert.equal(q("id/x").path, "/chat/id%2Fx");
  assert.notEqual(q("a").key, q("b").key);
  assert.notEqual(q("a").key, approval.key);
});

test("one clock for all kinds, unique live requests only, at most one reminder per interval", () => {
  const error = sessionAlert("error", "e", true, 1);
  const first = batchAlerts(empty, [q("a"), approval, error], 0);
  assert.deepEqual(first.messages, []);
  const live = [approval, q("b"), q("b"), error, { ...q("c"), supervised: true }];
  const busy = batchAlerts(first.state, live, interval - 1);
  assert.deepEqual(busy.messages, []);
  const due = batchAlerts(busy.state, live, interval);
  assert.equal(due.messages.length, 1);
  assert.equal(due.messages[0].title, "Baton - Còn 3 việc chờ bạn");
  assert.equal(due.messages[0].priority, 3);
  assert.equal(due.messages[0].message.split("\n").length, 3);
  assert.deepEqual(batchAlerts(due.state, live, 2 * interval - 1).messages, []);
  const next = batchAlerts(due.state, [q("b")], 2 * interval);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].path, "/chat/b");
  assert.deepEqual(batchAlerts(next.state, [], 3 * interval).messages, []);
});

test("resolved, supervised or replaced work cannot trigger a reminder", () => {
  const first = batchAlerts(empty, [approval], 0);
  const other = sessionAlert("approval", "a", false, "new");
  for (const alerts of [[], [other], [{ ...approval, supervised: true }]]) {
    const result = batchAlerts(first.state, alerts, interval);
    assert.deepEqual(result.messages, []);
    assert.deepEqual(batchAlerts(result.state, [approval], interval + 1).messages, []);
  }
  assert.deepEqual(empty, { active: {} });
});

test("reports and quota share the same normal priority digest", () => {
  const passed = { ...sessionAlert("report", "p", true, 1), passed: true };
  const failed = { ...sessionAlert("report", "f", true, 1), passed: false };
  const quota: Alert = { group: "quota", agent: "codex", key: "quota:codex", path: "/settings" };
  const all = [passed, failed, quota];
  const queued = batchAlerts(empty, all, 10);
  assert.deepEqual(queued.messages, []);
  const { messages } = batchAlerts(queued.state, all, interval + 10);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].priority, 3);
  assert.match(messages[0].message, /đã đạt/);
  assert.match(messages[0].message, /cần sửa/);
  assert.match(messages[0].message, /codex/);
});

test("preserve layout boundaries but ignore repaint of the active row", () => {
  const bare = (tail: string[]) => terminalAlert({ ...row, tail }, null, 0);
  assert.deepEqual(bare(["❯   Allow once", "No"]), bare(["Allow once", "No"]));
  assert.notDeepEqual(bare(["Allow once", "No"]), bare(["Allow onceNo"]));
  assert.match(approval.key, /^[a-f0-9]{64}$/);
  for (const text of ["Choose model", "Select model"]) assert.equal(bare([text]), null);
  const choice = parseReplyChoice("────────────\nWhich one?\n❯ 1. A\n  2. B")!;
  const ask = terminalAlert(row, choice, 0)!;
  assert.equal(ask.path, "/session/a?tab=chat");
  assert.notEqual(ask.key, terminalAlert(row, { ...choice, question: "Which task?" }, 0)?.key);
  assert.equal(terminalAlert(row, { ...choice, question: "Waiting for approval?" }, 0)?.group, "approval");
  assert.equal(terminalAlert(row, { ...choice, question: "Options" }, 0)?.group, "approval");
});

test("the same approval keeps its timer through spinner and clock changes", () => {
  const request = (line: string, cmd: string) => terminalAlert({ ...row, tail: [line, cmd, "Waiting for approval"] }, null, 0);
  assert.deepEqual(request("✻ Working (1s)", "$ echo one"), request("✽ Working (3s)", "$ echo one"));
  assert.deepEqual(request("12:40:16", "$ echo one"), request("12:40:29", "$ echo one"));
  for (const line of ["$ 12:40:16", "12:40:16 args", "ab:cd:ef"]) {
    assert.notDeepEqual(request(line, "$ echo one"), request("12:40:16", "$ echo one"));
  }
  assert.notDeepEqual(request("12:40:16", "$ echo one"), request("12:40:16", "$ echo two"));
});


test("digest minutes accept 60 through 120, invalid input uses 90", () => {
  for (const minutes of [60, 77, 120]) assert.equal(digestInterval(String(minutes)), minutes * 60_000);
  for (const invalid of ["", "59", "121", "66.6", "abc"]) assert.equal(digestInterval(invalid), interval);
});

test("large queues keep the total and fit in one body without leaking request contents", () => {
  const alerts = Array.from({ length: 500 }, (_, i) => q(String(i)));
  const { state } = batchAlerts(empty, alerts, 0);
  const { messages } = batchAlerts(state, alerts, interval);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].title, "Baton - Còn 500 việc chờ bạn");
  assert.ok(Buffer.byteLength(messages[0].message) < 4096);
  assert.match(messages[0].message, /việc khác$/);
  assert.doesNotMatch(messages[0].message, /secret/);
});
