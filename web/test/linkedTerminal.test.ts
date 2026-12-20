import assert from "node:assert/strict";
import test from "node:test";
import { fetchSessionSnapshot } from "../src/lib/batonApi.ts";
import { boardPins, boardSessions, terminalSession, type ChatSummary } from "../src/lib/chatApi.ts";
import { groupByHead, sidebarProject } from "../src/lib/mindMap.ts";
import { groupSessions } from "../src/lib/sessionGroups.ts";
import { sidebarStatus } from "../src/linear/sidebarStatus.ts";
import { chatTerminal } from "../src/lib/openChatTerminal.ts";
import { detailPath } from "../src/lib/detailTabs.ts";
import type { Session } from "../src/fixtures/data.ts";

const dialog = {
  id: "A", terminalId: "B", agent: "codex", title: "Baton - Sửa lỗi", cwd: "/home/dev/projects/Baton",
  state: "idle", account: null, mode: "auto", model: null, createdAt: 1, updatedAt: 2,
  openedBy: { agent: "Claude", sessionId: "head" }, lastMessage: { at: 2, text: "Tin cũ" },
} satisfies ChatSummary;
const terminal: Session = {
  uid: "B", agent: "codex", summary: dialog.title, dir: "Baton", openedBy: dialog.openedBy,
  status: "running", lines: ["Đang kiểm tra"], since: "đang chạy", activityAt_ms: 8,
};

test("active dialog A linked to terminal B has one overview row, project entry and conductor member", async t => {
  const active = [
    { ...dialog, kind: "dialog" },
    { id: "B", kind: "terminal", agent: dialog.agent, cwd: dialog.cwd, title: dialog.title,
      openedBy: dialog.openedBy, state: "working", live: true, activityAt_ms: 8 },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ sessions: active, screens: { B: "Đang kiểm tra" } }));
  const snapshot = await fetchSessionSnapshot();
  const rows = boardSessions(snapshot.sessions, [dialog]);
  const { heads, loose } = groupByHead(rows, rows, [], true);
  const groups = groupSessions(rows, rows, [], true);
  assert.deepEqual({
    overview: rows.length, project: rows.filter(s => sidebarProject(s) === "Baton").length,
    conductor: heads[0].sessionCount, workers: groups[0].workers, loose: loose.length,
  }, { overview: 1, project: 1, conductor: 1, workers: 1, loose: 0 });
  assert.equal(rows[0].uid, "chat:A");
  assert.equal(rows[0].terminalId, "B");
  assert.equal(heads[0].running, 1);
  assert.equal(sidebarStatus(rows[0].status), "running");
  assert.equal(rows[0].lines.at(-1), "Đang kiểm tra");
  assert.equal(rows[0].activityAt_ms, 8);
});

test("the linked terminal owns activity even when core marks the dialog working", () => {
  for (const status of ["running", "idle", "review", "error"] as const) {
    const b = { ...terminal, status, lines: [status], screen: status };
    const rows = boardSessions([b], [{ ...dialog, state: "working" }]);
    const a = rows.find(s => s.uid === "chat:A")!;
    assert.equal(a.status, status);
    assert.equal(a.lines.at(-1), status);
    assert.equal(a.screen, status);
    assert.equal(a.createdAt_ms, 1);
    assert.equal(a.lastMessage?.text, status);
  }
});

test("same titles do not imply a link and closing B restores A without mutating snapshots", () => {
  const other = { ...terminal, uid: "other" };
  const rows = boardSessions([terminal, other], [dialog]);
  assert.deepEqual(rows.map(s => s.uid), ["other", "chat:A"]);
  assert.deepEqual(boardPins(["B", "other", "chat:A"], rows), ["chat:A", "other"]);
  assert.equal(terminalSession(rows[1]).uid, "B");
  assert.equal(detailPath(rows[1].uid), "/chat/A");
  const [a] = boardSessions([], [dialog]);
  assert.equal(a.status, "idle");
  assert.equal(a.lastMessage?.text, "Tin cũ");
  assert.equal(a.terminalId, undefined);
  assert.deepEqual(boardSessions([terminal], [{ ...dialog, terminalId: null }]).map(s => s.uid), ["B", "chat:A"]);
  assert.deepEqual(boardSessions([terminal], []), [terminal]);
});

test("a linked head and children opened by either transport share one tree", () => {
  const child = (id: string) => ({ ...terminal, uid: "child-" + id, openedBy: { agent: "Codex", sessionId: id } });
  const rows = boardSessions([child("B"), { ...terminal, role: "head" }, child("A")], [{ ...dialog, role: "head" }]);
  const { heads, loose } = groupByHead(rows, rows, [], true);
  assert.deepEqual(heads.map(h => [h.id, h.sessionCount, h.running]), [["A", 3, 3]]);
  assert.equal(loose.length, 0);
});

test("a new terminal refreshes both lists before navigation and subsequent toggles reuse B", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    return Response.json({ sessionId: "B" });
  });
  const refresh = async (scope: string) => { calls.push(scope); };
  assert.equal(await chatTerminal("A", refresh), "/session/B?tab=terminal");
  assert.equal(await chatTerminal("A", refresh, "B"), "/session/B?tab=terminal");
  assert.deepEqual(calls, ["/api/chat/sessions/A/terminal", "sessions"]);
});

test("a linked terminal beyond the bundled screen cap still supplies its tail and status", async t => {
  const sessions = Array.from({ length: 17 }, (_, i) => ({
    id: i === 16 ? "B" : String(i), state: "waiting", attention: "approval", tail: ["Cần xác nhận"],
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ sessions, screens: {} }));
  const rows = boardSessions((await fetchSessionSnapshot()).sessions, [dialog]);
  assert.equal(rows.length, 17);
  assert.equal(rows.at(-1)?.status, "review");
  assert.equal(rows.at(-1)?.lines.at(-1), "Cần xác nhận");
});
