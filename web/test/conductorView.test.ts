import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Session, SessionStatus } from "../src/fixtures/data.ts";
import { cardOf, chipSubtitle, isOpen, reportGroups, sideTree, summarizeBoardIssues, type Board, type BoardItem } from "../src/lib/conductorView.ts";
import type { PlanRow, PlanTask } from "../src/lib/sessionGroups.ts";

const s = (uid: string, status: SessionStatus = "idle", parent?: string) =>
  ({ uid, status, summary: uid, openedBy: parent ? { agent: "x", sessionId: parent } : { agent: "Huy" } }) as Session;
const item = (sessionId: string, status: BoardItem["status"], over: Partial<BoardItem> = {}): BoardItem => ({
  sessionId, title: `Việc ${sessionId}`, taskId: null, status, round: 1, note: "", accept: { doneWhen: ["xanh"] }, checks: [], evidence: [], verdict: null, dirty: [], ...over,
});
const board = (head: string, items: BoardItem[], state: Board["state"] = "working"): Board => ({ head, state, items: Object.fromEntries(items.map((i) => [i.sessionId, i])) });
const task = (id: string, done = false, sessionId: string | null = null): PlanTask => ({ id, title: id, role: "", sessionId, waitsFor: [], done });
const plan = (id: string, tasks: PlanTask[], unanswered = 0): PlanRow => ({
  id,
  plan: { title: `Đợt ${id}`, updatedAt: "", note: "", decisions: Array.from({ length: unanswered }, (_, i) => ({ id: `q${i}`, question: "?", suggest: "", answer: null })), waves: [{ name: "1", tasks }] },
});

test("children hang under their conductor's chip, everything else is loose", () => {
  const t = sideTree([s("h"), s("lead", "running", "h"), s("w", "running", "lead"), s("solo")], [], [], []);
  assert.deepEqual(t.chips.map((c) => c.id), ["h"]);
  assert.deepEqual(t.chips[0].rows.map((r) => [r.session.uid, r.depth]), [["lead", 0], ["w", 1]]);
  assert.equal(t.chips[0].head?.uid, "h");
  assert.deepEqual(t.loose.map((x) => x.uid), ["solo"]);
});

test("a pinned session stays at the top and out of the chip", () => {
  const t = sideTree([s("h"), s("a", "running", "h"), s("b", "running", "h")], [], [], ["a"]);
  assert.deepEqual(t.pinned.map((x) => x.uid), ["a"]);
  assert.deepEqual(t.chips[0].rows.map((r) => r.session.uid), ["b"]);
  assert.equal(t.chips[0].running, 2, "still counted");
});

test("counts come from what Baton judged plus the planned tasks it has not seen", () => {
  const t = sideTree(
    [s("h"), s("a", "idle", "h"), s("b", "review", "h")],
    [plan("h", [task("t1", false, "a"), task("t2"), task("t3", true)], 1)],
    [board("h", [item("a", "passed", { taskId: "t1" }), item("b", "running")])],
    [],
  );
  const c = t.chips[0];
  assert.deepEqual([c.passed, c.total, c.waiting], [2, 4, 2]);
  assert.equal(c.title, "Đợt h");
});

test("what Baton gave up on waits for Huy; what passed is folded away; needs come first", () => {
  const t = sideTree([s("h"), s("ok", "idle", "h"), s("run", "running", "h"), s("bad", "idle", "h"), s("chk", "idle", "h")], [], [board("h", [item("ok", "passed"), item("bad", "needs_huy"), item("chk", "checking")])], []);
  const c = t.chips[0];
  assert.deepEqual(c.rows.map((r) => [r.session.uid, r.tag]), [["bad", "hỏng"], ["run", "live"], ["chk", "đang kiểm"]]);
  assert.deepEqual(c.done.map((r) => r.session.uid), ["ok"]);
  assert.equal(c.waiting, 1);
});

test("a report waiting to be taken is one thing that waits for Huy, its failures included", () => {
  const t = sideTree([s("h"), s("a", "idle", "h")], [], [board("h", [item("a", "passed"), item("b", "needs_huy"), item("c", "needs_huy")], "ready")], []);
  assert.equal(t.chips[0].waiting, 1);
});

test("accepted reports and already-closed failed children do not keep inflating waiting count", () => {
  const accepted = sideTree(
    [s("h"), s("a", "idle", "h")],
    [],
    [board("h", [item("a", "passed"), item("old-bad", "needs_huy")], "accepted")],
    [],
  );
  assert.equal(accepted.chips[0].waiting, 0);

  const workingWithClosedOldFail = sideTree(
    [s("h"), s("cur", "running", "h")],
    [],
    [board("h", [item("old-closed", "needs_huy"), item("cur", "running")], "working")],
    [],
  );
  assert.equal(workingWithClosedOldFail.chips[0].waiting, 0);
});

test("a closed child board with ownerHead folds under its owner instead of creating a phantom conductor chip", () => {
  const head = { ...s("h"), role: "head" as const };
  const childBoard: Board = {
    ...board("closed-worker", [item("rev", "needs_huy")], "ready"),
    ownerHead: "h",
  };
  const t = sideTree([head, s("cur", "idle", "h")], [], [childBoard], []);
  assert.deepEqual(t.chips.map((c) => c.id), ["h"]);
  assert.equal(t.chips[0].waiting, 1);
});

test("conductors that need Huy come first; one with nothing to show is left out", () => {
  const t = sideTree([s("h1"), s("a", "running", "h1"), s("h2"), s("b", "review", "h2")], [plan("gone", [])], [], []);
  assert.deepEqual(t.chips.map((c) => c.id), ["h2", "h1"]);
});

test("a chip opens when something new waits, and a choice to close it holds until then", () => {
  assert.equal(isOpen(undefined, 0, false), false);
  assert.equal(isOpen(undefined, 1, false), true);
  assert.equal(isOpen(undefined, 0, true), true);
  assert.equal(isOpen({ open: false, waiting: 1 }, 1, true), false);
  assert.equal(isOpen({ open: false, waiting: 1 }, 2, false), true);
  assert.equal(isOpen({ open: true, waiting: 0 }, 0, false), true);
});

test("the card lists failures first and says what nobody verified", () => {
  const card = cardOf(
    board("h", [
      item("a", "passed", { checks: [{ name: "test", ok: true, seconds: 14 }] }),
      item("b", "needs_huy", { note: "hỏng sau 2 vòng", verdict: { pass: false, criteria: [{ item: "neo góc", pass: false, evidence: "ở giữa" }], notVerified: ["Win+D"] }, dirty: ["x"] }),
    ], "ready"),
    "Đợt PUB",
  );
  assert.equal(card.summary, "1/2 việc đạt, 1 hỏng");
  assert.deepEqual(card.rows.map((r) => r.ok), [false, true]);
  assert.match(card.rows[0].proof, /neo góc: hỏng, ở giữa/);
  assert.match(card.rows[1].proof, /test xanh \(14s\)/);
  assert.deepEqual(card.unverified, ['Việc a: "xanh" chưa có ai chấm riêng', "Việc b: Win+D", "Việc b: còn 1 file chưa commit"]);
});

test("the sidebar and the overview use the conductor views", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("src/linear/LinearShell.tsx"), /<SidebarSessions/);
  assert.doesNotMatch(read("src/linear/LinearSessions.tsx"), /<HeadReports/);
  assert.doesNotMatch(read("src/linear/LinearSessions.tsx"), /<AcceptCards/);
  assert.match(read("src/linear/LinearSessions.tsx"), /<OverviewResets \/>[\s\S]*<ReportStrip/);
  assert.doesNotMatch(read("src/linear/HeadMailbox.tsx"), /<AcceptCard/);
  assert.match(read("src/linear/ReportStrip.tsx"), /<AcceptCard/);
});

test("explicit head is a root while keeping opener provenance", () => {
  const head = { ...s("head"), role: "head" as const, openedBy: { agent: "Claude", sessionId: "desktop" } };
  const tree = sideTree([head, s("child", "running", "head")], [], [], []);
  assert.deepEqual(tree.chips.map(c => c.id), ["head"]);
  assert.equal(tree.chips[0].head?.uid, "head");
  assert.deepEqual(tree.chips[0].rows.map(r => r.session.uid), ["child"]);
});

test("chat head without workers is visible once and nested heads do not join their opener", () => {
  const chat = { ...s("chat:head"), role: "head" as const, openedBy: { agent: "Claude", sessionId: "desktop" } };
  const standalone = sideTree([chat], [], [], []);
  assert.deepEqual(standalone.chips.map(c => c.id), ["head"]);
  assert.deepEqual(standalone.loose, []);
  const other = { ...s("other"), role: "head" as const, openedBy: { agent: "Claude", sessionId: "head" } };
  const tree = sideTree([chat, other, s("chat:child", "running", "head"), s("worker", "running", "other")], [], [], []);
  assert.deepEqual(tree.chips.map(c => c.id).sort(), ["head", "other"]);
  assert.deepEqual(tree.chips.find(c => c.id === "head")!.rows.map(r => r.session.uid), ["chat:child"]);
  assert.deepEqual(tree.loose, []);
});

test("summarizeBoardIssues distills concrete reasons and 1-click action options", () => {
  const b = board("h", [
    item("a", "passed", { checks: [{ name: "test", ok: true, seconds: 5 }] }),
    item("b", "needs_huy", {
      verdict: {
        pass: false,
        criteria: [{ item: "Trả PASS/FAIL", pass: false, evidence: "FAIL vì 2 lỗi. (1) GIF dài 32,9 giây. (2) Bước 5/5 lệch số liệu." }],
        notVerified: ["Chưa chạy recipe gate"],
      },
      evidence: [{ file: "/home/dev/Desktop/UI Lab/Alpha/shot.png", ok: false }],
    }),
  ], "ready");
  const brief = summarizeBoardIssues(b);
  assert.ok(brief.reasons.length >= 3 && brief.reasons.length <= 5);
  assert.ok(brief.reasons.some((r) => r.includes("GIF dài 32,9 giây")));
  assert.ok(brief.reasons.some((r) => r.includes("shot.png")));
  assert.deepEqual(brief.options.map((o) => o.id), ["fix", "skip", "custom"]);
  assert.equal(brief.options[0].primary, true);
  assert.match(brief.options[0].note ?? "", /Xử lý các điểm chưa đạt/);
});

test("sideTree hides closed conductors even with pending boards, while reportGroups keeps them", () => {
  const boards: Board[] = [
    board("dead-working", [item("old1", "needs_huy")], "working"),
    board("dead-ready", [item("old2", "passed")], "ready"),
    board("dead-returned", [item("old3", "needs_huy")], "returned"),
  ];
  const liveHead = { ...s("live-head", "idle"), role: "head" as const };
  const extWorker = s("w1", "running", "ext-head");
  const t = sideTree([liveHead, extWorker], [], boards, []);
  assert.deepEqual(t.chips.map((c) => c.id).sort(), ["ext-head", "live-head"]);
  assert.deepEqual(
    reportGroups(boards, [], ["ready", "working", "returned"]).map((g) => g.head).sort(),
    ["dead-ready", "dead-returned", "dead-working"],
  );
});

test("sidebar conductor chip drops x/y đạt and progress bar", () => {
  const sideSrc = readFileSync(new URL("../src/linear/SidebarSessions.tsx", import.meta.url), "utf8");
  const cssSrc = readFileSync(new URL("../src/linear/conductor.css", import.meta.url), "utf8");
  assert.doesNotMatch(sideSrc, /ln-cchip-bar/);
  assert.doesNotMatch(sideSrc, /đạt/i);
  assert.doesNotMatch(cssSrc, /\.ln-cchip-bar\b/);
  assert.deepEqual(chipSubtitle({ waiting: 0, running: 3, sessions: 3 }), { waiting: null, detail: "3 chạy" });
  assert.deepEqual(chipSubtitle({ waiting: 2, running: 0, sessions: 2 }), { waiting: "2 chờ bạn", detail: null });
  assert.deepEqual(chipSubtitle({ waiting: 1, running: 2, sessions: 3 }), { waiting: "1 chờ bạn", detail: "2 chạy" });
  assert.deepEqual(chipSubtitle({ waiting: 0, running: 0, sessions: 1 }), { waiting: null, detail: "1 phiên" });
});

test("stopped terminal records cannot keep a chip open, but one live descendant can", () => {
  const head = { ...s("h", "interrupted"), role: "head" as const, ended: true };
  const lead = { ...s("lead", "interrupted", "h"), ended: true };
  const boards = [board("h", [item("lead", "passed")], "ready")];
  const stoppedTree = sideTree([head, lead, s("solo")], [], boards, []);
  assert.deepEqual(stoppedTree.chips, []);
  assert.deepEqual(stoppedTree.loose.map(s => s.uid), ["solo"]);
  const child = s("child", "interrupted", "lead");
  assert.deepEqual(sideTree([head, lead, child], [], boards, ["child"]).chips.map(c => c.id), ["h"]);
  assert.deepEqual(reportGroups(boards, [head, lead])[0].boards, boards);
});

test("a completed child retains its fold and shows completion when expanded", () => {
  const tree = sideTree([s("child", "idle", "head")], [], [board("head", [item("child", "passed")])], []);
  assert.deepEqual(tree.chips[0].done.map(r => [r.session.uid, r.tag]), [["child", "xong"]]);
});
