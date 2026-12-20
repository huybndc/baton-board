import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_BLOCKS, buildMap, groupByHead, headFolder, overviewRows, repoOf } from "../src/lib/mindMap.ts";
import type { Plan } from "../src/lib/sessionGroups.ts";
import type { Session } from "../src/fixtures/data.ts";

const BRAIN = "0b0b0b0b-0000-0000-0000-000000000000";
const s = (uid: string, parent: string | null, status: Session["status"] = "running", cwd = "/home/dev/projects/Baton"): Session => ({
  uid,
  openedBy: parent ? { agent: "x", sessionId: parent } : null,
  agent: "copilot",
  dir: "",
  rawCwd: cwd,
  status,
  since: "",
  summary: `việc ${uid}`,
  lines: [],
});
const plan = (over: Partial<Plan> = {}): Plan => ({ title: "Kế hoạch", updatedAt: "", note: "", decisions: [], waves: [], ...over });

describe("repoOf", () => {
  it("lấy tên repo, bỏ phần worktree", () => {
    assert.equal(repoOf("/home/dev/projects/Gamma.worktrees/gamma-4-gop-y"), "Gamma");
    assert.equal(repoOf("/home/dev/projects/baton_old/core.worktrees/so-do"), "core");
    assert.equal(repoOf("/home/dev/projects/mini-projects"), "mini-projects");
    assert.equal(repoOf(null), "");
  });
});

describe("headFolder", () => {
  const beta = s("beta", BRAIN, "running", "/home/dev/projects/Beta");
  const baton = s("baton", BRAIN);
  const brain = s(BRAIN, null);

  it("nhạc trưởng ngoài Baton có con ở Beta và Baton không phụ thuộc thứ tự", () => {
    assert.equal(headFolder(null, [beta, baton]), "Nhạc trưởng");
    assert.equal(headFolder(null, [baton, beta]), "Nhạc trưởng");
  });

  it("đầu não trong Baton có con ở nhiều dự án cũng vào Nhạc trưởng", () => {
    assert.equal(headFolder(brain, [beta, baton]), "Nhạc trưởng");
  });

  it("giữ cách xếp cũ cho một dự án, kể cả worktree và nhóm chưa có con", () => {
    const worktree = s("worker", BRAIN, "idle", "/home/dev/projects/Beta.worktrees/fix");
    assert.equal(headFolder(null, [beta, worktree]), "Beta");
    assert.equal(headFolder(brain, [beta]), "Baton");
    assert.equal(headFolder(brain, []), "Baton");
    assert.equal(headFolder(null, []), "Nhạc trưởng");
  });
});

describe("buildMap", () => {
  it("phiên cấp 2 có con là một khối; con của nó là lá; repo gom từ cả khối", () => {
    const all = [s(BRAIN, null), s("L", BRAIN, "running", "/home/dev/projects/Gamma"), s("W1", "L", "running", "/home/dev/projects/Gamma.worktrees/a"), s("W2", "L", "idle", "/home/dev/projects/Beta")];
    const m = buildMap(BRAIN, all, null);
    assert.equal(m.brain?.uid, BRAIN);
    assert.equal(m.blocks.length, 1);
    assert.equal(m.blocks[0].lead?.uid, "L");
    assert.deepEqual(m.blocks[0].leaves.map((l) => (l.kind === "session" ? l.session.uid : l.task.id)), ["W1", "W2"]);
    assert.deepEqual(m.blocks[0].repos, ["Gamma", "Beta"]);
  });

  it("phiên đầu não mở thẳng, không có con và không thuộc khối nào: gom vào khối Việc lẻ", () => {
    const m = buildMap(BRAIN, [s("A", BRAIN), s("B", BRAIN)], null);
    assert.equal(m.blocks.length, 1);
    assert.equal(m.blocks[0].title, "Việc lẻ");
    assert.equal(m.blocks[0].lead, null);
    assert.equal(m.blocks[0].leaves.length, 2);
  });

  it("việc trong kế hoạch: task có phiên vào đúng khối theo block, task chưa mở là lá mờ, task xong chưa mở thì bỏ", () => {
    const p = plan({
      waves: [
        { name: "Đợt 1", tasks: [
          { id: "t1", title: "trưởng PUB", role: "", sessionId: "P", waitsFor: [], done: false, block: "PUB và Baton" },
          { id: "t2", title: "commit PUB", role: "", sessionId: null, waitsFor: ["q1"], done: false, block: "PUB và Baton" },
          { id: "t3", title: "cũ", role: "", sessionId: null, waitsFor: [], done: true, block: "PUB và Baton" },
        ] },
      ],
    });
    const m = buildMap(BRAIN, [s("P", BRAIN)], p);
    assert.equal(m.blocks.length, 1);
    assert.equal(m.blocks[0].title, "PUB và Baton");
    assert.equal(m.blocks[0].lead?.uid, "P");
    assert.deepEqual(m.blocks[0].leaves.map((l) => l.kind), ["task"]);
  });

  it("câu hỏi chưa trả lời gắn vào khối; câu không có khối chỉ tính ở tổng", () => {
    const p = plan({
      decisions: [
        { id: "q1", question: "?", suggest: "", answer: null, block: "Dọn mockup" },
        { id: "q2", question: "?", suggest: "", answer: "ok", block: "Dọn mockup" },
        { id: "q3", question: "?", suggest: "", answer: null },
      ],
      waves: [{ name: "Đợt 3", tasks: [{ id: "t", title: "lọc", role: "", sessionId: null, waitsFor: [], done: false, block: "Dọn mockup" }] }],
    });
    const m = buildMap(BRAIN, [], p);
    assert.deepEqual(m.blocks[0].asks.map((d) => d.id), ["q1"]);
    assert.deepEqual(m.asks.map((d) => d.id), ["q1", "q3"]);
    assert.equal(m.blocks[0].waiting, true);
  });

  it(`tối đa ${MAX_BLOCKS} khối; khối chờ bạn lên trước; phần dư đếm vào overflow`, () => {
    const all = [s("a", BRAIN), s("a1", "a", "idle"), s("b", BRAIN), s("b1", "b"), s("c", BRAIN), s("c1", "c"), s("d", BRAIN), s("d1", "d"), s("e", BRAIN, "review"), s("e1", "e"), s("f", BRAIN), s("f1", "f", "idle")];
    const m = buildMap(BRAIN, all, null);
    assert.equal(MAX_BLOCKS, 4);
    assert.equal(m.blocks.length, 4);
    assert.equal(m.blocks[0].lead?.uid, "e", "khối có phiên chờ duyệt đứng đầu");
    assert.equal(m.overflow, 2);
    assert.equal(m.sessionCount, 12);
  });

  it("đầu não ngoài Baton: không có brain, vẫn dựng khối từ kế hoạch và phiên con", () => {
    const m = buildMap(BRAIN, [s("x", BRAIN), s("x1", "x")], plan());
    assert.equal(m.brain, null);
    assert.equal(m.blocks.length, 1);
  });
});

describe("groupByHead: Lưới thẻ và Danh sách gom phiên theo đầu não → khối", () => {
  const all = [s(BRAIN, null), s("L", BRAIN, "running"), s("W1", "L", "idle"), s("X", BRAIN, "running"), s("LOOSE1", null, "running"), s("LOOSE2", null, "idle")];
  const rows = [{ id: BRAIN, plan: plan({ title: "Chạy nốt", decisions: [{ id: "q1", question: "?", suggest: "", answer: null, block: "Khối A" }], waves: [{ name: "Đợt 1", tasks: [{ id: "t1", title: "Việc chưa mở", role: "", sessionId: null, waitsFor: [], done: false, block: "Khối A" }] }] }) }];

  it("mỗi đầu não một dải, khối giữ trưởng việc làm thẻ đầu; phiên ngoài đầu não vào việc lẻ", () => {
    const g = groupByHead(all, all, rows, true);
    assert.equal(g.heads.length, 1);
    const h = g.heads[0];
    assert.equal(h.title, "Chạy nốt");
    assert.equal(h.asks, 1);
    const lead = h.blocks.find((b) => b.lead?.uid === "L")!;
    assert.deepEqual(lead.cards.map((c) => (c.kind === "session" ? c.session.uid : c.task.id)), ["L", "W1"]);
    assert.ok(h.blocks.some((b) => b.title === "Khối A" && b.cards.some((c) => c.kind === "task")));
    assert.deepEqual(g.loose.map((x) => x.uid), ["LOOSE1", "LOOSE2"]);
  });

  it("theo bộ lọc: chỉ giữ phiên khớp, bỏ việc kế hoạch, bỏ khối rỗng không có câu hỏi", () => {
    const shown = all.filter((x) => x.status === "running");
    const g = groupByHead(shown, all, rows, false);
    const h = g.heads[0];
    assert.ok(h.blocks.every((b) => b.cards.every((c) => c.kind === "session" && c.session.status === "running")));
    assert.ok(h.blocks.some((b) => b.title === "Khối A"), "khối có câu chờ vẫn hiện");
    assert.deepEqual(g.loose.map((x) => x.uid), ["LOOSE1"]);
  });

  it("đầu não không còn gì khớp bộ lọc thì ẩn cả dải", () => {
    const g = groupByHead([all[4]], all, [], false);
    assert.equal(g.heads.length, 0);
    assert.deepEqual(g.loose.map((x) => x.uid), ["LOOSE1"]);
  });
});

describe("overviewRows", () => {
  it("keeps parents before children across groups, sorted siblings and loose last", () => {
    const all = [s("solo", null), s("nested", "job"), s("chat:job", BRAIN), s("b", BRAIN),
      s("chat:"+BRAIN, null), s("other", "remote")];
    const { heads } = groupByHead(all, all, [], true);
    const rows = overviewRows(all, all, heads);
    assert.deepEqual(rows.map(r => [r.session?.uid ?? r.id,r.kind,r.lines]), [
      ["chat:"+BRAIN,"head",[]], ["chat:job","child",[true]], ["nested","child",[true,false]],
      ["b","child",[false]], ["remote","head",[]], ["other","child",[false]], ["solo","loose",[]],
    ]);
    const filtered = overviewRows([all[1]], all, heads);
    assert.deepEqual(filtered.map(r=>[r.id,!!r.session]),[[BRAIN,false],["job",false],["nested",true]]);
  });
  it("keeps jobs beyond the map limit and never duplicates loose sessions", () => {
    const all = [s(BRAIN,null), ...Array.from({length:MAX_BLOCKS+2},(_,i)=>s("job"+i,BRAIN))];
    const rows = overviewRows(all,all,groupByHead(all,all,[],true).heads);
    assert.deepEqual(rows.map(r=>r.session?.uid),all.map(s=>s.uid));
  });
});
