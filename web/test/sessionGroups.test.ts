import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ageText, groupSessions, nextWave, shortDir, taskState, waitingOn, type Plan, type PlanRow } from "../src/lib/sessionGroups.ts";
import type { Session } from "../src/fixtures/data.ts";

const O = "f4dae703-1111-2222-3333-444444444444";
const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";
const C = "cccccccc-0000-0000-0000-000000000003";
const H = "dddddddd-0000-0000-0000-000000000004";
const U = "eeeeeeee-0000-0000-0000-000000000005";

const s = (uid: string, openedBy: Session["openedBy"], status: Session["status"] = "running"): Session => ({
  uid,
  openedBy,
  agent: "codex",
  dir: "web",
  status,
  since: "",
  summary: uid.slice(0, 4),
  lines: [],
});
const by = { agent: "Claude Code", sessionId: O };

const plan: Plan = {
  title: "Baton · ba mục hấp thụ",
  updatedAt: "",
  note: "",
  decisions: [{ id: "q1", question: "Dùng số cũ?", suggest: "có", answer: null }],
  waves: [
    {
      name: "Đợt 1",
      tasks: [
        { id: "t1", title: "Core", role: "", sessionId: A, waitsFor: [], done: false },
        { id: "t2", title: "Web", role: "", sessionId: B, waitsFor: ["q1"], done: false },
        { id: "t3", title: "Soát test", role: "", sessionId: C, waitsFor: [], done: true },
      ],
    },
    { name: "Đợt 2", tasks: [{ id: "t4", title: "Danh sách gom nhóm", role: "", sessionId: null, waitsFor: ["t2"], done: false }] },
  ],
};
const rows: PlanRow[] = [{ id: O, plan }];

describe("gom phiên theo đầu não", () => {
  const all = [s(H, { agent: "Huy" }, "idle"), s(U, null, "idle"), s(A, by), s(B, by), s(C, by, "idle")];

  it("theo id đầu não, rồi tên agent; Huy và không ký có nhóm riêng", () => {
    const groups = groupSessions(all, all, [], false);
    assert.deepEqual(groups.map((g) => g.title), ["Bạn tự mở", "Chưa rõ ai mở", "Claude Code (f4dae703)"]);
    const orch = groups[2];
    assert.deepEqual([orch.key, orch.workers, orch.running, orch.planable, orch.by], [O, 3, 2, true, null]);
    assert.equal(groups[0].planable, false);
    assert.equal(groupSessions([s(A, { agent: "Copilot" })], all, [], false)[0].title, "Copilot");
  });

  it("có kế hoạch: tên kế hoạch, câu chờ và đợt; nhóm có câu chờ lên đầu", () => {
    const [first] = groupSessions(all, all, rows, true);
    assert.equal(first.title, plan.title);
    assert.equal(first.by, "Claude Code (f4dae703)");
    assert.equal(first.pending.length, 1);
    assert.deepEqual(first.wave, { at: 1, of: 2 });
  });

  it("đầu não là phiên trong Baton thì đứng đầu nhóm của nó, kể cả khi Huy mở nó", () => {
    const list = [s(A, by), s(O, { agent: "Huy" })];
    const groups = groupSessions(list, list, [], false);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].sessions.map((x) => x.uid), [O, A]);
    assert.equal(groups[0].orchestratorUid, O);
    assert.equal(groups[0].workers, 1);
  });

  it("dòng đã ghim rời nhóm nhưng vẫn được đếm; nhóm chỉ còn kế hoạch vẫn hiện khi không lọc", () => {
    const [g] = groupSessions([], all, rows, true);
    assert.deepEqual([g.sessions.length, g.workers], [0, 3]);
    assert.deepEqual(groupSessions([], all, rows, false), []);
    const finished: Plan = { ...plan, decisions: [], waves: [{ name: "Đợt 1", tasks: [{ ...plan.waves[0].tasks[2] }] }] };
    assert.deepEqual(groupSessions([], [], [{ id: O, plan: finished }], true), []);
    const broken = groupSessions([], [], [{ id: O, error: "not valid JSON" }], true);
    assert.equal(broken[0].planError, "not valid JSON");
  });

  it("trạng thái việc lấy từ phiên thật; chạy trong lúc câu nó chờ chưa trả lời là chạy sớm", () => {
    const byId = new Map(all.map((x) => [x.uid, x]));
    const [t1, t2, t3] = plan.waves[0].tasks;
    assert.equal(taskState(t1, plan, byId), "running");
    assert.equal(taskState(t2, plan, byId), "early");
    assert.deepEqual(waitingOn(t2, plan), [1]);
    assert.equal(taskState(t3, plan, byId), "done");
    assert.equal(taskState({ ...t1, sessionId: H }, plan, byId), "ended");
    assert.equal(taskState({ ...t1, sessionId: "99999999-0000-0000-0000-000000000009" }, plan, byId), "closed");
    assert.equal(taskState(plan.waves[1].tasks[0], plan, byId), "unopened");
    const answered: Plan = { ...plan, decisions: [{ ...plan.decisions[0], answer: "có" }] };
    assert.equal(taskState(t2, answered, byId), "running");
  });

  it("dòng chưa mở: đợt kế tiếp và nó đang chờ gì", () => {
    assert.deepEqual(nextWave(plan), { name: "Đợt 2", title: "Danh sách gom nhóm", wait: "chờ đợt 1 xong" });
    const asks: Plan = { ...plan, waves: [{ name: "Đợt 1", tasks: [{ ...plan.waves[1].tasks[0], waitsFor: ["q1"] }] }] };
    assert.equal(nextWave(asks)?.wait, "chờ câu 1");
    const ready: Plan = { ...plan, decisions: [], waves: [{ name: "Đợt 1", tasks: [{ ...plan.waves[1].tasks[0], waitsFor: [] }] }] };
    assert.equal(nextWave(ready)?.wait, "sẵn sàng mở");
  });

  it("tuổi phiên và đường dẫn ngắn", () => {
    const now = 1_000_000_000_000;
    assert.equal(ageText(now - 18 * 60_000, now), "18p");
    assert.equal(ageText(now - 2 * 3_600_000, now), "2g");
    assert.equal(ageText(now - 3 * 86_400_000, now), "3 ngày");
    assert.equal(ageText(null, now), "—");
    assert.equal(shortDir({ rawCwd: "/home/dev/projects/baton_old/core", dir: "core" }), "baton_old/core");
    assert.equal(shortDir({ rawCwd: "/mnt/c/x", dir: "x" }), "/mnt/c/x");
    assert.equal(shortDir({ dir: "web" }), "web");
  });
});

describe("màn chính gọn", () => {
  const page = readFileSync(new URL("../src/linear/LinearSessions.tsx", import.meta.url), "utf8");

  it("bỏ bốn ô số liệu, khối hạn mức theo tài khoản và dòng đồng bộ; giữ băng vượt ngưỡng và Standby chung", () => {
    for (const gone of ["ln-kpi-grid", "ln-quota-grid", "InlineQuotaManual", "Đồng bộ lúc", "Hạn mức theo tài khoản"]) assert.ok(!page.includes(gone), gone);
    for (const kept of ["vượt ngưỡng", "Standby chung", "<SessionList"]) assert.ok(page.includes(kept), kept);
  });
});

it("gom Hỏi nhanh cho phiên trên bảng và phiên cũ, giữ nguyên dự án và nhóm giao việc", () => {
  const rawCwd = "/home/dev/projects/_scratch";
  const quick = { ...s("chat:" + H, { agent: "Huy" }), rawCwd };
  const old = { ...s(U, null), rawCwd: rawCwd + "/" };
  const project = { ...s(C, null), rawCwd: rawCwd + "-other" };
  const worker = { ...s(A, by), rawCwd };
  const list = [quick, old, project, worker, s(B, { agent: "Huy" })];
  const groups = groupSessions(list, list, [], false);
  assert.deepEqual(groups.map(g => g.title), ["Hỏi nhanh", "Chưa rõ ai mở", "Claude Code (f4dae703)", "Bạn tự mở"]);
  assert.deepEqual(groups[0].sessions, [quick, old]);
  assert.equal(groups[0].planable, false);
  assert.equal(shortDir(quick), "Thư mục nháp");
  assert.equal(shortDir(old), "Thư mục nháp");
  assert.equal(shortDir(project), "_scratch-other");
  assert.equal(shortDir({ ...quick, rawCwd: "/other/_scratch" }), "/other/_scratch");
});
