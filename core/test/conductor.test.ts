import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { allowedChecks, buildReport, createConductor, evidenceProblem, parseAccept, parseVerdict, type Accept, type ConductorDeps } from "../src/conductor.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-cond-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const HEAD = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
const BUSY = "• Working (esc to interrupt)";
const QUIET = "done.\n❯ ";
const ASKING = "Do you want to proceed?\n❯ 1. Yes\n  2. No";

const accept = (over: Partial<Accept> = {}): Accept => ({ doneWhen: ["test xanh"], check: ["test"], evidence: [], review: false, ...over });

let n = 0;
function rig(over: Partial<ConductorDeps> = {}) {
  const dir = path.join(tmp, `r${n++}`);
  const cwd = path.join(dir, "work");
  mkdirSync(cwd, { recursive: true });
  const screens: Record<string, string | null> = { [HEAD]: QUIET, [A]: BUSY, [B]: BUSY };
  const sent: [string, string][] = [];
  const pushes: [string, boolean][] = [];
  const checksRun: string[] = [];
  const results: boolean[] = [];
  let now = 1_000_000;
  const deps: ConductorDeps = {
    dir,
    screen: (id) => screens[id] ?? null,
    send: async (id, text) => void sent.push([id, text]),
    runCheck: async (cmd) => {
      checksRun.push(cmd);
      const ok = results.length ? results.shift()! : true;
      return { ok, tail: ok ? "" : "1 failing: expected 2 got 3", seconds: 1 };
    },
    review: async () => ({ pass: true, criteria: [], notVerified: [] }),
    facts: () => ({ commits: ["abc123 fix"], dirty: [], final: "Đã sửa." }),
    onReport: (head, passed) => pushes.push([head, passed]),
    plan: () => null,
    now: () => now,
    ...over,
  };
  const c = createConductor(deps);
  const watch = (id: string, a = accept(), taskId: string | null = null) =>
    c.watch(HEAD, { sessionId: id, title: id === A ? "Việc A" : "Việc B", cwd, agent: "claude", taskId, accept: a, commands: Object.fromEntries(a.check.map((x) => [x, `npm run ${x}`])) });
  const tick = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      now += 10_000;
      await c.tick();
      await c.idle();
    }
  };
  const finishTurn = async (id: string) => {
    screens[id] = BUSY;
    await tick();
    screens[id] = QUIET;
    await tick(3);
  };
  return { c, deps, dir, cwd, screens, sent, pushes, checksRun, results, watch, tick, finishTurn, item: (id: string) => c.list()[0].items[id], board: () => c.list()[0], toHead: () => sent.filter(([id]) => id === HEAD).map(([, t]) => t).join("\n") };
}

test("a child that finishes is checked without anyone asking, and the head is told", async () => {
  const r = rig();
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  assert.deepEqual(r.checksRun, ["npm run test"]);
  assert.equal(r.item(A).status, "passed");
  assert.match(r.toHead(), /Việc A.*ĐẠT/);
});

test("a child with a background command still running is not judged yet", async () => {
  const r = rig();
  r.watch(A);
  await r.tick();
  r.screens[A] = "● Đang đo.\n✻ Brewed for 3s · 1 shell still running\n❯ ";
  await r.tick(6);
  assert.deepEqual([r.checksRun, r.item(A).status], [[], "running"]);
  r.screens[A] = QUIET;
  await r.tick(5);
  assert.equal(r.item(A).status, "passed");
});

test("a child that finished before the first look is still caught", async () => {
  const r = rig();
  r.watch(A);
  r.screens[A] = QUIET;
  await r.tick(5);
  assert.equal(r.checksRun.length, 0, "too early to call a quiet new session finished");
  await r.tick(12);
  assert.equal(r.item(A).status, "passed");
});

test("a short pause is not a finish", async () => {
  const r = rig();
  r.watch(A);
  await r.tick();
  r.screens[A] = QUIET;
  await r.tick(2);
  r.screens[A] = BUSY;
  await r.tick();
  assert.equal(r.checksRun.length, 0);
});

test("a failing check goes back to the worker, twice at most, then to Huy", async () => {
  const r = rig();
  r.results.push(false, false);
  r.watch(A);
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "running");
  assert.equal(r.item(A).round, 2);
  const fix = r.sent.find(([id]) => id === A)![1];
  assert.match(fix, /expected 2 got 3/);
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "needs_huy");
  assert.equal(r.sent.filter(([id]) => id === A).length, 1);
});

test("missing evidence fails even when the command passes", async () => {
  const r = rig();
  r.watch(A, accept({ evidence: ["shot.txt"] }));
  await r.finishTurn(A);
  assert.equal(r.item(A).round, 2);
  writeFileSync(path.join(r.cwd, "shot.txt"), "x\nKẾT LUẬN: XONG");
  r.item(A).createdAt_ms = 0;
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "passed");
});

test("fresh evidence outside the work folder is allowed", async () => {
  const r = rig();
  writeFileSync(path.join(r.dir, "outside.txt"), "x\nKẾT LUẬN: XONG");
  r.watch(A, accept({ evidence: ["../outside.txt"] }));
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "passed");
});

test("evidence left over from before the session does not count", async () => {
  const r = rig();
  writeFileSync(path.join(r.cwd, "old.txt"), "x");
  utimesSync(path.join(r.cwd, "old.txt"), 100, 100);
  r.watch(A, accept({ evidence: ["old.txt"] }));
  await r.finishTurn(A);
  assert.notEqual(r.item(A).status, "passed");
});

test("there is nothing to accept before the report is packed", async () => {
  const r = rig();
  r.watch(A);
  const d = await r.c.decide(HEAD, { accept: true });
  assert.equal(d.ok, false);
  assert.equal(r.board().state, "working");
});

test("a reviewer that says no, or cannot be read, never counts as passed", async () => {
  const no = rig({ review: async () => ({ pass: false, criteria: [{ item: "nút neo góc", pass: false, evidence: "ảnh cho thấy ở giữa" }], notVerified: [] }) });
  no.watch(A, accept({ review: true }));
  await no.finishTurn(A);
  assert.equal(no.item(A).round, 2);
  assert.match(no.sent.find(([id]) => id === A)![1], /nút neo góc/);
  const broken = rig({ review: async () => ({ error: "hết quota" }) });
  broken.watch(A, accept({ review: true }));
  await broken.finishTurn(A);
  assert.equal(broken.item(A).status, "needs_huy");
});

test("nothing is typed into a head that is working or showing a dialog", async () => {
  const r = rig();
  r.screens[HEAD] = ASKING;
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(3);
  assert.equal(r.toHead(), "");
  r.screens[HEAD] = QUIET;
  await r.tick(2);
  assert.match(r.toHead(), /Việc A/);
});

test("a child asking for approval is reported to the head once", async () => {
  const r = rig();
  r.watch(A);
  r.screens[A] = ASKING;
  await r.tick(6);
  assert.equal(r.toHead().match(/cần duyệt/g)?.length, 1);
  assert.equal(r.checksRun.length, 0);
});

test("the report is packed once every task is settled, and Huy decides", async () => {
  const r = rig();
  r.watch(A);
  r.watch(B);
  await r.finishTurn(A);
  assert.equal(r.board().state, "working");
  await r.finishTurn(B);
  await r.tick(2);
  assert.equal(r.board().state, "ready");
  assert.match(r.board().report!, /\| Mục \| Đạt\/Hỏng \| Bằng chứng \|/);
  assert.match(r.board().report!, /abc123 fix/);
  assert.match(r.board().report!, /Chưa verify/);
  assert.deepEqual(r.pushes, []);
  await r.c.decide(HEAD, { accept: false, note: "thiếu ảnh" });
  assert.equal(r.board().state, "returned");
  await r.tick(3);
  assert.match(r.toHead(), /thiếu ảnh/);
  assert.deepEqual(r.pushes, [], "Huy already handled the report by returning it");
});

test("work that starts again after the report is judged and reported again", async () => {
  const r = rig();
  r.watch(A);
  await r.finishTurn(A);
  await r.tick();
  await r.c.decide(HEAD, { accept: false, note: "sửa thêm" });
  r.results.push(true);
  await r.finishTurn(A);
  await r.tick();
  assert.equal(r.board().state, "ready");
  assert.equal(r.checksRun.length, 2);
  await r.c.decide(HEAD, { accept: true });
  await r.tick(3);
  assert.match(r.toHead(), /đã NHẬN/);
});

test("a planned task that is not opened yet keeps the report back", async () => {
  const task = (id: string) => ({ id, title: id, role: "", sessionId: null, waitsFor: [], done: false });
  const r = rig({ plan: () => ({ title: "Đợt", updatedAt: "", note: "", decisions: [], waves: [{ name: "1", tasks: [task("t1"), task("t2")] }] }) });
  r.watch(A, accept(), "t1");
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(r.board().state, "working");
});

test("a level-2 lead is not judged while its own workers are unsettled", async () => {
  const r = rig();
  r.watch(A);
  r.c.watch(A, { sessionId: B, title: "Thợ", cwd: r.cwd, agent: "claude", taskId: null, accept: accept(), commands: { test: "npm run test" } });
  await r.finishTurn(A);
  assert.equal(r.checksRun.length, 0);
});

test("a child closed before its check is flagged, and the state survives a restart", async () => {
  const r = rig();
  r.watch(A);
  r.results.push(false);
  r.screens[A] = null;
  await r.tick(2);
  assert.equal(r.item(A).status, "needs_huy");
  const again = createConductor({ dir: r.dir, screen: () => null, send: async () => {}, runCheck: async () => ({ ok: true, tail: "", seconds: 0 }), review: async () => ({ error: "x" }), facts: () => ({ commits: [], dirty: [], final: "" }), plan: () => null, now: () => 0 });
  assert.equal(again.list()[0].items[A].status, "needs_huy");
});

test("acceptance needs a done-when line and at least one way to prove it", () => {
  assert.equal(typeof parseAccept(undefined), "string");
  assert.equal(typeof parseAccept({ doneWhen: [], check: ["test"] }), "string");
  assert.equal(typeof parseAccept({ doneWhen: ["x"] }), "string");
  assert.deepEqual(parseAccept({ doneWhen: ["x"], check: ["test"] }), { doneWhen: ["x"], check: ["test"], evidence: [], review: false });
  assert.equal((parseAccept({ doneWhen: ["x"], evidence: ["a.png"] }) as Accept).review, true, "a picture needs someone to look at it");
});

test("only named checks of the repo or of Huy's policy may run", () => {
  const repo = path.join(tmp, "Repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ scripts: { test: "node --test", deploy: "x" } }));
  const got = allowedChecks(repo, "Repo", { conductor: { checks: { Repo: { py: "pytest -q" }, Other: { nuke: "rm" } } } });
  assert.deepEqual(got, { test: "npm run test", py: "pytest -q" });
});

test("a verdict is read from the reviewer's answer only when it is complete", () => {
  assert.deepEqual(parseVerdict('ok\n```json\n{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"e"}],"notVerified":[]}\n```', ["a"]), { pass: true, criteria: [{ item: "a", pass: true, evidence: "e" }], notVerified: [] });
  assert.ok("error" in parseVerdict("trông ổn", ["a"]));
  assert.equal((parseVerdict('{"pass":true,"criteria":[{"item":"a","pass":false,"evidence":""}]}', ["a"]) as { pass: boolean }).pass, false);
  assert.ok("error" in parseVerdict('{"pass":true,"criteria":[]}', ["a"]), "a pass that judged nothing");
});

test('a closed source routes report and return notifications to its recorded current head', async () => {
  const current = 'cccccccc-1111-4111-8111-111111111111';
  const r = rig({ reportDestination: id => id === HEAD ? current : id });
  r.screens[HEAD] = null; r.screens[current] = QUIET;
  r.watch(A); await r.finishTurn(A); await r.tick(2);
  assert.equal(r.board().state, 'ready');
  assert.ok(r.sent.some(([id,text]) => id === current && text.includes('đóng gói báo cáo')));
  await r.c.decide(HEAD,{accept:false,note:'Kiểm lại bằng chứng'}); await r.tick(2);
  assert.ok(r.sent.some(([id,text]) => id === current && text.includes('Kiểm lại bằng chứng')));
  assert.ok(!r.sent.some(([id,text]) => id === HEAD && text.includes('Kiểm lại bằng chứng')));
});

test("verdict takes the last complete verdict amid prose, fences and other braces", () => {
  const v = (pass: boolean) => JSON.stringify({pass, criteria:[{item:"a",pass,evidence:'brace } and \"quote\" { inside'}]});
  assert.equal((parseVerdict('intro {bad}\n```json\n'+v(true)+'\n```\n{"usage":1}', ["a"]) as {pass:boolean}).pass, true);
  assert.equal((parseVerdict(v(true)+'\ncorrected: '+v(false), ["a"]) as {pass:boolean}).pass, false);
  assert.ok("error" in parseVerdict(v(true)+'\n{"pass":true,"criteria":[]}', ["a"]));
});

test("duplicate or unrelated criteria cannot cover missing doneWhen lines", () => {
  const criteria = ["a", "a"].map(item => ({item,pass:true,evidence:"ok"}));
  assert.ok("error" in parseVerdict(JSON.stringify({pass:true,criteria}), ["a","b"]));
});

for (const accepted of [true, false]) test(`decision reaches opener and its conductor once (${accepted})`, async () => {
  const parent = "external-conductor";
  const mail: [string, string][] = [];
  const r = rig({ parent: () => parent, mail: (id, text) => { mail.push([id, text]); } });
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal((await r.c.decide(HEAD, { accept: accepted, note: "thiếu ảnh" })).ok, true);
  assert.equal((await r.c.decide(HEAD, { accept: accepted, note: "thiếu ảnh" })).ok, false);
  await r.tick(5);
  assert.equal(mail.length, 1);
  assert.equal(mail[0][0], parent);
  assert.match(mail[0][1], new RegExp(HEAD));
  assert.match(mail[0][1], accepted ? /NHẬN/ : /TRẢ LẠI.*thiếu ảnh/);
  assert.equal(r.toHead().match(accepted ? /NHẬN/g : /TRẢ LẠI/g)?.length, 1);
});

test("parent decision waits for a free terminal and survives reload without recursive forwarding", async () => {
  const r = rig({ parent: () => B });
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  await r.tick(3);
  assert.equal(r.sent.filter(([id]) => id === B).length, 0);
  const reloaded = createConductor(r.deps);
  r.screens[B] = QUIET;
  for (let t = 0; t < 4; t++) await reloaded.tick();
  assert.equal(r.sent.filter(([id]) => id === B).length, 1);
  const again = createConductor(r.deps);
  for (let t = 0; t < 4; t++) await again.tick();
  assert.equal(r.sent.filter(([id]) => id === B).length, 1);
});

test("self parent cannot duplicate a decision", async () => {
  const r = rig({ parent: () => HEAD });
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  await r.tick(5);
  assert.equal(r.toHead().match(/NHẬN/g)?.length, 1);
});

test("opening the next wave cannot discard pending decisions", async () => {
  const r = rig({ parent: () => B });
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  r.watch(A);
  r.screens[B] = QUIET;
  await r.tick(4);
  assert.equal(r.sent.filter(([id, text]) => id === B && text.includes("NHẬN")).length, 1);
  assert.equal(r.toHead().match(/NHẬN/g)?.length, 1);
});

test("a pending decision follows a handoff but cannot return to its source", async () => {
  let destination = B;
  const r = rig({ parent: () => B, destination: () => destination });
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  destination = A;
  await r.tick(4);
  assert.equal(r.sent.filter(([id, text]) => id === A && text.includes("NHẬN")).length, 1);
  assert.equal(r.sent.filter(([id]) => id === B).length, 0);
});

test("an external report owner receives its own decision through the mailbox too", async () => {
  const mail: [string, string][] = [];
  const r = rig({ mail: (id, text) => { mail.push([id, text]); } });
  r.screens[HEAD] = null;
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  await r.tick(4);
  assert.equal(mail.filter(([id, text]) => id === HEAD && text.includes("NHẬN")).length, 1);
});

test("a parent send failure keeps its notice queued without blocking the owner", async () => {
  let attempts = 0;
  const r = rig({ parent: () => B });
  const send = r.deps.send;
  r.deps.send = async (id, text) => {
    if (id === B && attempts++ === 0) throw new Error("chat became busy");
    await send(id, text);
  };
  r.screens[B] = QUIET;
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  await r.c.decide(HEAD, { accept: true });
  await r.tick(2);
  assert.match(r.toHead(), /NHẬN/);
  await r.tick(4);
  assert.equal(r.sent.filter(([id]) => id === B).length, 1);
});

test("packed report tells the head to finish passed work within scope without accepting for Huy", async () => {
  const r = rig();
  r.watch(A);
  await r.finishTurn(A);
  await r.tick(2);
  const message = r.toHead();
  assert.match(message, /tự kiểm kết quả/);
  assert.match(message, /finish\.py <id> --merge-into main --close/);
  assert.match(message, /ĐẠT.*trong phạm vi/);
  assert.match(message, /tóm tắt.*\.report\.md/);
  assert.match(message, /Không bấm.*Nhận.*thay Huy/);
  assert.match(message, /không sửa hoặc thay file.*\.report\.md/);
  assert.match(message, /UI chưa duyệt.*deploy.*dữ liệu thật.*khó hoàn tác.*hỏi Huy/);
});

for (const live of [true, false]) test(`owner and immediate parent each receive a decision once (source live=${live})`, async () => {
  const parent = 'cccccccc-2222-4222-8222-222222222222';
  const r = rig({ parent: () => parent, destination: id => id, reportDestination: () => parent });
  r.screens[HEAD] = live ? QUIET : null; r.screens[parent] = QUIET;
  r.watch(A); await r.finishTurn(A); await r.tick(3);
  await r.c.decide(HEAD, {accept:true}); await r.tick(4);
  const received = (id: string) => r.sent.filter(([to,text]) => to === id && text.includes('NHẬN')).length;
  assert.equal(received(HEAD), live ? 1 : 0);
  assert.equal(received(parent), 1);
});

for (const review of [false, true]) test(`closed child still checks fresh evidence and review (review=${review})`, async () => {
  const r = rig({ facts: () => ({ commits: [], dirty: [], final: "ĐẠT" }) });
  r.watch(A, accept({ evidence: ["proof.md"], review }));
  writeFileSync(path.join(r.cwd, "proof.md"), "Independent review: ĐẠT\nKẾT LUẬN: XONG");
  r.screens[A] = null;
  await r.tick(3);
  assert.deepEqual(r.checksRun, ["npm run test"]);
  assert.equal(r.item(A).status, "passed");
  assert.equal(r.item(A).final, "ĐẠT");
  assert.equal(r.board().state, "ready");
});
test("closed child with missing evidence cannot pass despite final ĐẠT", async () => {
  const r = rig({ facts: () => ({ commits: [], dirty: [], final: "ĐẠT" }) });
  r.watch(A, accept({ evidence: ["missing.md"] }));
  r.screens[A] = null;
  await r.tick(3);
  assert.deepEqual(r.checksRun, ["npm run test"]);
  assert.equal(r.item(A).status, "needs_huy");
  assert.match(r.item(A).note, /phiên đã đóng/);
});

test("closed child with a failed review is not passed or sent a retry", async () => {
  const r = rig({ review: async () => ({ pass: false, criteria: [{item:"test xanh",pass:false,evidence:"bug"}], notVerified: [] }) });
  r.watch(A, accept({ review: true }));
  r.screens[A] = null;
  await r.tick(3);
  assert.equal(r.item(A).status, "needs_huy");
  assert.equal(r.sent.some(([id]) => id === A), false);
});

test("an incomplete report can only leave the queue as skipped or returned", async () => {
  const r = rig({ review: async () => ({ error: "thiếu kết quả" }) });
  r.watch(A, accept({review:true}));
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal((await r.c.decide(HEAD, {accept:true})).ok, false);
  const report = r.board().report;
  assert.equal(r.c.skip(HEAD).ok, true);
  assert.equal(r.board().state, "skipped");
  assert.equal(r.item(A).status, "needs_huy");
  assert.equal(r.board().report, report);
  assert.equal(r.c.skip(HEAD).ok, false);
  assert.doesNotMatch(r.toHead(), /đã NHẬN/);
  r.watch(B);
  await r.finishTurn(B);
  await r.tick(2);
  const restored = createConductor(r.deps).list()[0];
  assert.equal(restored.skippedHistory?.length, 1);
  assert.equal(restored.skippedHistory[0].items[A].status, "needs_huy");
  assert.equal(restored.items[B].status, "passed");
  assert.equal(restored.state, "ready");
  assert.equal(r.c.skip(HEAD).ok, false);
});

for (const mode of ["review", "closed-review", "symlink", "commit"]) test(`old evidence provenance: ${mode}`, async () => {
  const r = rig({ review: async () => ({pass:true, criteria:[{item:"test xanh",pass:true,evidence:"Đã đọc proof.md"}],notVerified:[]}) });
  if (mode === "symlink") mkdirSync(path.join(r.cwd, "real"));
  const target = path.join(mode === "symlink" ? path.join(r.cwd, "real") : r.cwd, "proof.md");
  writeFileSync(target, "verified contents\nKẾT LUẬN: XONG"); utimesSync(target, 1, 1);
  let commits: string[] = [];
  if (mode === "commit") {
    const git = (...args: string[]) => execFileSync("git", args, {cwd:r.cwd,encoding:"utf8"}).trim();
    git("init", "-q"); git("add", "proof.md");
    git("-c","user.name=Test","-c","user.email=test@example.com","commit","-qm","proof");
    commits = [git("rev-parse","HEAD") + " proof"];
    r.deps.facts = () => ({commits,dirty:[],final:""});
  }
  if (mode === "symlink") { symlinkSync(target,path.join(r.cwd,"link.md")); utimesSync(target, new Date(), new Date()); }
  r.watch(A, accept({evidence:[mode === "symlink" ? "link.md" : "proof.md"], review:mode.includes("review")}));
  if (mode === "closed-review") r.screens[A] = null;
  else { await r.tick(); r.screens[A] = QUIET; }
  await r.tick(3);
  assert.equal(r.item(A).status,"passed");
  if (mode === "closed-review") assert.match(r.item(A).note,/đã kiểm bởi review/);
});
for (const kind of ["missing", "empty", "unrelated", "rejected", "incomplete", "broken-link"]) test(`review cannot bypass evidence: ${kind}`, async () => {
  const r = rig({review:async () => ({pass:kind !== "rejected",criteria:[{item:"test xanh",pass:kind !== "rejected",evidence:kind === "unrelated" ? "other.md" : "proof.md"}],notVerified:[]})});
  const file = path.join(r.cwd,"proof.md");
  if (kind === "broken-link") symlinkSync(path.join(r.cwd,"absent"),file);
  else if (kind !== "missing") {writeFileSync(file,kind === "empty" ? "" : "proof\nKẾT LUẬN: XONG");utimesSync(file,1,1);}
  r.watch(A,accept({evidence:["proof.md"],review:true,doneWhen:kind === "incomplete" ? ["test xanh","tiêu chí còn thiếu"] : ["test xanh"]})); r.screens[A]=null;
  await r.tick(3); assert.equal(r.item(A).status,"needs_huy");
  assert.equal(r.item(A).evidence[0].ok,false);
});

test("an associated commit cannot vouch for changed bytes", async () => {
  const r = rig();
  const git = (...args:string[]) => execFileSync("git",args,{cwd:r.cwd,encoding:"utf8"}).trim();
  git("init","-q"); writeFileSync(path.join(r.cwd,"proof.md"),"committed\nKẾT LUẬN: XONG"); git("add","proof.md");
  git("-c","user.name=Test","-c","user.email=test@example.com","commit","-qm","proof");
  const sha = git("rev-parse","HEAD"); r.deps.facts=()=>({commits:[sha],dirty:[],final:"ĐẠT"});
  writeFileSync(path.join(r.cwd,"proof.md"),"different\nKẾT LUẬN: XONG"); utimesSync(path.join(r.cwd,"proof.md"),1,1);
  r.watch(A,accept({evidence:["proof.md"]})); r.screens[A]=null; await r.tick(3);
  assert.equal(r.item(A).status,"needs_huy");
});

for (const reference of ['Đã đọc proof.md.', 'proof.md: đạt', 'Đã đọc thư mục/proof file.md.']) test(`review file reference: ${reference}`, async () => {
  const file = reference.includes('thư mục') ? 'thư mục/proof file.md' : 'proof.md';
  const r = rig({review:async () => ({pass:true,criteria:[{item:'test xanh',pass:true,evidence:reference}],notVerified:[]})});
  mkdirSync(path.dirname(path.join(r.cwd,file)),{recursive:true});
  writeFileSync(path.join(r.cwd,file),'proof\nKẾT LUẬN: XONG'); utimesSync(path.join(r.cwd,file),1,1);
  r.watch(A,accept({evidence:[file],review:true}));r.screens[A]=null;await r.tick(3);
  assert.equal(r.item(A).status,'passed');
});
for (const reference of ['other-proof.md','proof.md.bak','dir/proof.md']) test(`unrelated file reference: ${reference}`, async () => {
  const r = rig({review:async () => ({pass:true,criteria:[{item:'test xanh',pass:true,evidence:reference}],notVerified:[]})});
  writeFileSync(path.join(r.cwd,'proof.md'),'proof\nKẾT LUẬN: XONG');utimesSync(path.join(r.cwd,'proof.md'),1,1);
  r.watch(A,accept({evidence:['proof.md'],review:true}));r.screens[A]=null;await r.tick(3);
  assert.equal(r.item(A).status,'needs_huy');
});
test('a session commit cannot vouch for an untouched inherited file', async () => {
  const r = rig();
  const git = (...args:string[]) => execFileSync('git',args,{cwd:r.cwd,encoding:'utf8'}).trim();
  const commit = () => git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','proof');
  git('init','-q');writeFileSync(path.join(r.cwd,'proof.md'),'old\nKẾT LUẬN: XONG');git('add','proof.md');commit();
  writeFileSync(path.join(r.cwd,'other.md'),'new');git('add','other.md');commit();
  const sha=git('rev-parse','HEAD');r.deps.facts=()=>({commits:[sha],dirty:[],final:''});
  utimesSync(path.join(r.cwd,'proof.md'),1,1);
  r.watch(A,accept({evidence:['proof.md']}));r.screens[A]=null;await r.tick(3);
  assert.equal(r.item(A).status,'needs_huy');
});

test("review matches relative path or unique basename for absolute evidence paths", async () => {
  const r = rig({
    review: async () => ({
      pass: true,
      criteria: [{ item: "test xanh", pass: true, evidence: "Đã mở laptop-01-Hộp nhắc.gif và docs/proof.md." }],
      notVerified: [],
    }),
  });
  const extDir = path.join(r.dir, "UI Lab");
  mkdirSync(extDir, { recursive: true });
  const extFile = path.join(extDir, "laptop-01-Hộp nhắc.gif");
  writeFileSync(extFile, "gif-bytes");
  utimesSync(extFile, 1, 1);

  const relAbs = path.join(r.cwd, "docs", "proof.md");
  mkdirSync(path.dirname(relAbs), { recursive: true });
  writeFileSync(relAbs, "doc-bytes\nKẾT LUẬN: XONG");
  utimesSync(relAbs, 1, 1);

  r.watch(A, accept({ evidence: [extFile, relAbs], review: true }));
  r.screens[A] = null;
  await r.tick(3);
  assert.equal(r.item(A).status, "passed");
  assert.deepEqual(r.item(A).evidence.map((e) => e.ok), [true, true]);
});

test("duplicate basenames or conflicting dir prefix cannot match by basename", async () => {
  const r = rig({
    review: async () => ({
      pass: true,
      criteria: [{ item: "test xanh", pass: true, evidence: "Đã mở proof.md và other/unique.md." }],
      notVerified: [],
    }),
  });
  for (const rel of ["a/proof.md", "b/proof.md", "dir/unique.md"]) {
    const p = path.join(r.cwd, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, "data\nKẾT LUẬN: XONG");
    utimesSync(p, 1, 1);
  }
  r.watch(A, accept({ evidence: ["a/proof.md", "b/proof.md", "dir/unique.md"], review: true }));
  r.screens[A] = null;
  await r.tick(3);
  assert.equal(r.item(A).status, "needs_huy");
  assert.deepEqual(r.item(A).evidence.map((e) => e.ok), [false, false, false]);
});

test("autoAcceptPassed skips ready queue for 100% passed boards but keeps incomplete boards in ready", async () => {
  const okRig = rig({ autoAcceptPassed: true });
  okRig.watch(A);
  await okRig.finishTurn(A);
  await okRig.tick(2);
  assert.equal(okRig.board().state, "accepted");
  assert.deepEqual(okRig.pushes, [], "a live head gets the auto-accepted result directly");
  assert.match(okRig.toHead(), /đã tự nhận báo cáo/);

  const away = rig({ autoAcceptPassed: true });
  away.screens[HEAD] = null;
  away.watch(A);
  await away.finishTurn(A);
  await away.tick(2);
  assert.deepEqual(away.pushes, [[HEAD, true]], "retain the normal-priority fallback when the head is gone");

  const badRig = rig({ autoAcceptPassed: true, review: async () => ({ pass: false, criteria: [{ item: "test xanh", pass: false, evidence: "lỗi thật" }], notVerified: [] }) });
  badRig.watch(A, accept({ review: true }));
  badRig.screens[A] = null;
  await badRig.tick(3);
  assert.equal(badRig.board().state, "ready");
  await badRig.c.decide(HEAD, { accept: false, note: "sửa lại" });
  assert.deepEqual(badRig.pushes, [[HEAD, false]]);
});

test("queued verification re-reads the pane before running any check", async () => {
  const r = rig();
  r.watch(A);
  await r.tick();
  r.screens[A] = QUIET;
  await r.tick(2);
  let reads = 0;
  r.deps.screen = id => id === A && ++reads > 1 ? BUSY : r.screens[id];
  await r.tick();
  assert.deepEqual(r.checksRun, []);
  assert.equal(r.item(A).status, "running");
  assert.equal(r.item(A).round, 1);
  r.deps.screen = id => r.screens[id];
  await r.tick(3);
  assert.equal(r.item(A).status, "passed");
});

test("a worker restarting during checks cannot be marked passed", async () => {
  const r = rig();
  r.watch(A);
  r.deps.runCheck = async () => {
    r.screens[A] = BUSY;
    return { ok: true, tail: "", seconds: 1 };
  };
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "running");
  assert.equal(r.item(A).round, 1);
});

for (const ext of ["md", "txt"]) test(`document-only evidence must end with the agreed verdict (${ext})`, async () => {
  const r = rig();
  const file = `audit.${ext}`;
  r.watch(A, accept({ check: [], evidence: [file], doneWhen: ["Dòng cuối KẾT LUẬN: XONG"] }));
  writeFileSync(path.join(r.cwd, file), "KẾT LUẬN: XONG\nKẾT LUẬN: CHƯA XONG");
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "running");
  assert.match(r.sent.find(([id]) => id === A)![1], /KẾT LUẬN: XONG/);
  writeFileSync(path.join(r.cwd, file), "Đã kiểm\r\nKẾT LUẬN: XONG\r\n");
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "passed");
});

test("document evidence needs a final verdict only when the contract asks for one", async () => {
  const r = rig();
  r.watch(A, accept({ check: [], evidence: ["design.md"], doneWhen: ["Leave the architecture in design.md"] }));
  writeFileSync(path.join(r.cwd, "design.md"), "# Architecture\nCore talks to web over HTTP.");
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "passed");
});

test("only the internal outbox carries the current question, options and link once per request", async () => {
  const r = rig();
  r.watch(A);
  const dialog = (cmd: string) => ["unrelated transcript", "────────────", "Bash command", cmd, ASKING].join("\n");
  for (const cmd of ["npm test", "git status"]) {
    r.screens[A] = dialog(cmd);
    await r.tick(3);
    for (const part of [cmd, "Do you want to proceed?", "Yes", "No", `/session/${A}?tab=terminal`]) {
      assert.ok(r.toHead().includes(part), part);
    }
    assert.doesNotMatch(r.toHead(), /unrelated transcript/);
  }
  assert.equal(r.toHead().match(/cần duyệt/g)?.length, 2);
  assert.deepEqual(r.pushes, []);
});

test("protected requests never enter the outbox or push", async () => {
  const r = rig();
  r.watch(A);
  r.screens[A] = ["────────────", "cat .env.local", "value-to-withhold", ASKING].join("\n");
  await r.tick(3);
  assert.match(r.toHead(), /được bảo vệ/);
  assert.ok(r.toHead().includes(A));
  assert.doesNotMatch(r.toHead(), /\.env|value-to-withhold/);
  assert.deepEqual(r.pushes, []);
});

test("evidence named at opening must be an artifact in the work folder or ~/.local/state", () => {
  const cwd = "/home/u/projects/Repo";
  const home = "/home/u";
  const bad = (f: string) => assert.equal(typeof evidenceProblem(f, cwd, home), "string", f);
  const good = (f: string) => assert.equal(evidenceProblem(f, cwd, home), null, f);
  for (const f of ["/tmp/out.md", "/tmp", "tests/e2e/flow.spec.js", "src/a.ts", "core/test/x.md", "web/tests/a.png", "a.test.ts", "b.spec.mjs", "ui.test.snap", "tool.py", "run.sh", "../Other/proof.md", "/home/u/elsewhere/proof.md", "/home/u/.local/statefake/x.md", "/home/u/projects/Repo.worktrees/job/docs/a.md"]) bad(f);
  for (const f of ["docs/proof.md", "shot.png", "/home/u/projects/Repo/docs/a.md", "/home/u/.local/state/ci/ket-qua.md", "mockup.html", "report.json"]) good(f);
  assert.match(evidenceProblem("/tmp/x.md", cwd, home)!, /\/tmp: file tạm/);
  assert.match(evidenceProblem("src/a.ts", cwd, home)!, /mã nguồn|test/);
  assert.match(evidenceProblem("/home/u/x.md", cwd, home)!, /ngoài/);
  // a worktree made at opening is not there yet: its folder rule waits for the check, the rest does not
  assert.equal(evidenceProblem("/home/u/projects/Repo.worktrees/job/docs/a.md", cwd, home, false), null);
  assert.match(evidenceProblem("/tmp/x.md", cwd, home, false)!, /\/tmp/);
  assert.match(evidenceProblem("src/a.ts", cwd, home, false)!, /mã nguồn/);
});

test("a link in the work folder to a file outside it is not evidence", async () => {
  const r = rig();
  const outside = mkdtempSync(path.join(os.tmpdir(), "baton-out-"));
  writeFileSync(path.join(outside, "proof.md"), "ok\n");
  symlinkSync(path.join(outside, "proof.md"), path.join(r.cwd, "proof.md"));
  r.watch(A, accept({ evidence: ["proof.md"] }));
  await r.finishTurn(A);
  rmSync(outside, { recursive: true, force: true });
  assert.notEqual(r.item(A).status, "passed");
  const proof = r.item(A).evidence.find((e) => e.file === "proof.md");
  assert.equal(proof?.ok, false);
  assert.match(proof?.reason ?? "", /qua liên kết/);
});

test("every failing check keeps its name in the note", async () => {
  const r = rig();
  r.deps.runCheck = async (cmd) => ({ ok: false, tail: `${cmd} ${"x".repeat(900)}`, seconds: 1 });
  r.watch(A, accept({ check: ["test", "lint", "typecheck"] }));
  await r.finishTurn(A);
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(r.item(A).status, "needs_huy");
  for (const name of ["test", "lint", "typecheck"]) assert.match(r.item(A).note, new RegExp(`lệnh ${name} đỏ`));
  assert.ok(r.item(A).note.length <= 800, `${r.item(A).note.length}`);
});

test("a review that answers after the time limit leaves no verdict", async () => {
  let fire: () => void = () => {};
  let answer: (v: { pass: boolean; criteria: never[]; notVerified: never[] }) => void = () => {};
  let reached: () => void = () => {};
  const asked = new Promise<void>((res) => { reached = res; });
  const r = rig({
    verifyLimitMs: 1000,
    timer: () => new Promise<void>((res) => { fire = res; }),
    review: () => new Promise((res) => { answer = res; reached(); }),
  });
  r.watch(A, accept({ review: true }));
  r.screens[A] = QUIET;
  let t = 2_000_000;
  r.deps.now = () => t;
  for (let i = 0; i < 20; i++) { t += 10_000; await r.c.tick(); }
  await asked;
  fire();
  await r.c.idle();
  assert.equal(r.item(A).status, "needs_huy");
  answer({ pass: true, criteria: [], notVerified: [] });
  await new Promise((res) => setImmediate(res));
  assert.equal(r.item(A).verdict ?? null, null);
});

test("a gated session cannot pass with evidence outside its own folder", async () => {
  const r = rig();
  writeFileSync(path.join(r.dir, "outside.md"), "x\n");
  r.c.watch(HEAD, { sessionId: A, title: "Việc A", cwd: r.cwd, agent: "claude", taskId: null, accept: accept({ evidence: [path.join(r.dir, "outside.md")] }), commands: { test: "npm run test" }, gated: true });
  await r.finishTurn(A);
  assert.notEqual(r.item(A).status, "passed");
  assert.equal(r.item(A).evidence[0].ok, false);
});

test("a live session whose screen cannot be read is neither judged nor typed into", async () => {
  const { UNREAD_SCREEN } = await import("../src/conductor.ts");
  const r = rig();
  r.screens[HEAD] = UNREAD_SCREEN;
  r.watch(A);
  await r.finishTurn(A);
  assert.equal(r.item(A).status, "passed");
  await r.tick(4);
  assert.equal(r.sent.length, 0);
  r.screens[HEAD] = QUIET;
  await r.tick(3);
  assert.ok(r.sent.length > 0);
  const u = rig();
  u.watch(A);
  u.screens[A] = BUSY;
  await u.tick();
  u.screens[A] = UNREAD_SCREEN;
  await u.tick(5);
  assert.equal(u.item(A).status, "running");
  assert.equal(u.checksRun.length, 0);
});

test("needs_huy says the session closed before the check only when it had", async () => {
  const before = rig();
  before.watch(A, accept({ evidence: ["missing.md"] }));
  before.screens[A] = null;
  await before.tick(3);
  assert.match(before.item(A).note, /^phiên đã đóng trước khi kiểm xong/);
  assert.match(before.item(A).note, /thiếu bằng chứng missing\.md/);

  const during = rig();
  during.deps.runCheck = async () => { during.screens[A] = null; return { ok: false, tail: "boom", seconds: 1 }; };
  during.watch(A);
  await during.finishTurn(A);
  await during.tick(2);
  assert.equal(during.item(A).status, "needs_huy");
  assert.doesNotMatch(during.item(A).note, /đóng trước khi kiểm/);
  assert.match(during.item(A).note, /lệnh test đỏ: boom/);

  const twice = rig();
  twice.results.push(false, false);
  twice.watch(A);
  await twice.finishTurn(A);
  await twice.finishTurn(A);
  await twice.tick(2);
  assert.equal(twice.item(A).status, "needs_huy");
  assert.match(twice.item(A).note, /^hỏng sau 2 vòng: lệnh test đỏ/);
});

test("a check round over its time limit goes to Huy and the queue moves on", async () => {
  let fire: () => void = () => {};
  const aborted: string[] = [];
  const r = rig({
    verifyLimitMs: 25 * 60_000,
    timer: (ms) => { assert.equal(ms, 25 * 60_000); return new Promise<void>((res) => { fire = res; }); },
  });
  r.deps.runCheck = (cmd, _cwd, signal) => {
    r.checksRun.push(cmd);
    if (r.checksRun.length > 1) return Promise.resolve({ ok: true, tail: "", seconds: 1 });
    return new Promise((res) => signal?.addEventListener("abort", () => { aborted.push(cmd); res({ ok: true, tail: "", seconds: 1 }); }));
  };
  r.watch(A);
  r.watch(B);
  r.screens[A] = QUIET;
  r.screens[B] = QUIET;
  let t = 2_000_000;
  r.deps.now = () => t;
  for (let i = 0; i < 20; i++) { t += 10_000; await r.c.tick(); }
  assert.equal(r.item(A).status, "checking");
  assert.equal(r.item(B).status, "checking");
  assert.equal(typeof r.item(A).checkingSince_ms, "number");
  assert.equal(r.item(B).checkingSince_ms, null, "B waits in the queue");
  fire();
  await r.c.idle();
  assert.equal(r.item(A).status, "needs_huy");
  assert.match(r.item(A).note, /quá trần 25 phút/);
  assert.deepEqual(aborted, ["npm run test"]);
  assert.equal(r.item(B).status, "passed");
});

test("a worker whose own review session passed after its last commit is not reviewed again", async () => {
  const R = "cccccccc-1111-4111-8111-111111111111";
  let reviews = 0;
  let head = "a1";
  const r = rig({ review: async () => { reviews++; return { pass: true, criteria: [{ item: "test xanh", pass: true, evidence: "ok" }], notVerified: [] }; }, headSha: () => head });
  r.screens[R] = BUSY;
  r.watch(A, accept({ review: true }));
  r.c.watch(A, { sessionId: R, title: "Kiểm", cwd: r.cwd, agent: "copilot", taskId: null, role: "review", accept: accept({ check: ["test"] }), commands: { test: "npm run test" } });
  await r.finishTurn(R);
  await r.tick(2);
  const reviewItem = r.c.list().find((b) => b.head === A)!.items[R];
  assert.equal(reviewItem.status, "passed");
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(r.item(A).status, "passed");
  assert.equal(reviews, 0);
  assert.equal(r.item(A).note, `đã kiểm bởi phiên ${R}`);
  assert.doesNotMatch(r.board().report ?? buildReport(r.board(), null), /chưa có ai chấm riêng/);

  // a commit after the review passed means the review no longer covers the work
  head = "b2";
  r.screens[A] = BUSY;
  await r.tick();
  r.screens[A] = QUIET;
  await r.tick(5);
  assert.equal(reviews, 1);
  assert.equal(r.item(A).note, "");
});

test("a review session is not credited when HEAD moved while it was judged", async () => {
  const R = "eeeeeeee-1111-4111-8111-111111111111";
  let head = "a1";
  let reviews = 0;
  const r = rig({ headSha: () => head, review: async () => { reviews++; return { pass: true, criteria: [{ item: "test xanh", pass: true, evidence: "ok" }], notVerified: [] }; } });
  r.screens[R] = BUSY;
  r.watch(A, accept({ review: true }));
  r.c.watch(A, { sessionId: R, title: "Kiểm", cwd: r.cwd, agent: "copilot", taskId: null, role: "review", accept: accept(), commands: { test: "npm run test" } });
  // the worker commits B while the review of A waits for its check
  r.deps.runCheck = async (cmd) => { r.checksRun.push(cmd); head = "b2"; return { ok: true, tail: "", seconds: 1 }; };
  await r.finishTurn(R);
  await r.tick(2);
  assert.equal(r.c.list().find((b) => b.head === A)!.items[R].status, "passed");
  assert.equal(r.c.list().find((b) => b.head === A)!.items[R].settledHead, null);
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(reviews, 1);
  assert.notEqual(r.item(A).note, `đã kiểm bởi phiên ${R}`);
});

test("a passed review from a board saved before turnHead existed does not credit the worker", async () => {
  const R = "ffffffff-1111-4111-8111-111111111111";
  let reviews = 0;
  const r = rig({ review: async () => { reviews++; return { pass: true, criteria: [{ item: "test xanh", pass: true, evidence: "ok" }], notVerified: [] }; }, headSha: () => "b2" });
  r.screens[R] = BUSY;
  r.watch(A, accept({ review: true }));
  r.c.watch(A, { sessionId: R, title: "Kiểm", cwd: r.cwd, agent: "copilot", taskId: null, role: "review", accept: accept(), commands: { test: "npm run test" } });
  await r.finishTurn(R);
  await r.tick(2);
  const reviewItem = r.c.list().find((b) => b.head === A)!.items[R];
  assert.equal(reviewItem.settledHead, "b2");
  // an old board: no record of the commit the reviewer was handed
  delete reviewItem.turnHead;
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(reviews, 1);
  assert.notEqual(r.item(A).note, `đã kiểm bởi phiên ${R}`);
});

test("a session in a folder it did not get from Baton still shows its commits to the reviewer", async () => {
  const { changesOf } = await import("../src/conductorHost.ts");
  let head: string | null = null;
  const r = rig({ headSha: () => head });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: r.cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
  git("init", "-q");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "gốc");
  head = git("rev-parse", "HEAD");
  r.watch(A);
  const opened = r.item(A);
  writeFileSync(path.join(r.cwd, "b.txt"), "việc của phiên\n");
  git("add", "b.txt");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "thêm b");
  assert.match(changesOf({ ...opened, commits: [] }), /\+việc của phiên/);
  // a patch past git's read buffer still gives the reviewer its first part
  writeFileSync(path.join(r.cwd, "big.txt"), "dòng dài của patch lớn\n".repeat(400_000));
  git("add", "big.txt");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "thêm big");
  const big = changesOf({ ...opened, commits: [] });
  assert.match(big, /\+việc của phiên/);
  assert.match(big, /cắt bớt/);
});

test("a session opened on a repo with no commit yet still shows its first commits to the reviewer", async () => {
  const { changesOf } = await import("../src/conductorHost.ts");
  const r = rig({ headSha: () => null });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: r.cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  r.watch(A);
  const opened = { ...r.item(A), createdAt_ms: Date.now() - 60_000 };
  assert.match(changesOf({ ...opened, commits: [] }), /chưa có commit/);
  writeFileSync(path.join(r.cwd, "c.txt"), "commit đầu tiên\n");
  git("add", "c.txt");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "đầu");
  assert.match(changesOf({ ...opened, commits: [] }), /\+commit đầu tiên/);
});

test("a reviewer without a shell gets the session's commits as a patch", async () => {
  const { reviewPrompt } = await import("../src/conductorHost.ts");
  const r = rig();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: r.cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(path.join(r.cwd, "a.txt"), "dòng mới\n");
  git("add", "a.txt");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "thêm a");
  const sha = git("rev-parse", "HEAD");
  r.watch(A);
  const prompt = reviewPrompt({ ...r.item(A), commits: [`${sha} thêm a`] });
  assert.match(prompt, /\+dòng mới/);
  assert.match(prompt, new RegExp(`commit ${sha}`));
  assert.match(reviewPrompt({ ...r.item(A), commits: [] }), /chưa có commit/);
});

test("a worker without a reviewer job still credits its passed review session", async () => {
  const R = "dddddddd-1111-4111-8111-111111111111";
  const r = rig({ headSha: () => "a1" });
  r.screens[R] = BUSY;
  r.watch(A);
  r.c.watch(A, { sessionId: R, title: "Kiểm", cwd: r.cwd, agent: "copilot", taskId: null, role: "review", accept: accept(), commands: { test: "npm run test" } });
  await r.finishTurn(R);
  await r.tick(2);
  await r.finishTurn(A);
  await r.tick(2);
  assert.equal(r.item(A).status, "passed");
  assert.equal(r.item(A).note, `đã kiểm bởi phiên ${R}`);
  assert.doesNotMatch(r.board().report ?? buildReport(r.board(), null), /chưa có ai chấm riêng/);
});

test("a legacy review from Codex or the worker cannot replace independent acceptance", async () => {
  for (const agent of ["codex", "claude"]) {
    let reviews = 0;
    const r = rig({ headSha: () => "same", review: async () => {
      reviews++;
      return { pass: true, criteria: [], notVerified: [] };
    } });
    r.watch(A, accept({ review: true }));
    r.c.watch(A, { sessionId: B, title: "Kiểm", cwd: r.cwd, agent, taskId: null,
      role: "review", accept: accept(), commands: { test: "npm run test" } });
    await r.finishTurn(B);
    await r.tick(2);
    assert.equal(r.c.list().find(b => b.head === A)!.items[B].status, "passed");
    await r.finishTurn(A);
    await r.tick(2);
    assert.equal(reviews, 1, agent);
  }
});

// Weak mobile network (19/12): 4 settled boards were rewritten every tick with only updatedAt_ms changed. Each
// write fires the "conductor" event, and every open phone downloads the whole board list again (~170 KB).
test("a board that did not change is not written again, so phones are not told to reload", async () => {
  const { readFileSync } = await import("node:fs");
  for (const end of ["returned", "working"] as const) {
    const r = rig();
    r.watch(A);
    r.watch(B);
    await r.finishTurn(A);
    if (end === "returned") {
      await r.finishTurn(B);
      await r.tick(2);
      await r.c.decide(HEAD, { accept: false, note: "thiếu ảnh" });
    }
    await r.tick(6);
    const file = path.join(r.dir, "conductor", `${HEAD}.json`);
    const before = readFileSync(file, "utf8");
    const at = r.board().updatedAt_ms;
    await r.tick(5);
    assert.equal(r.board().updatedAt_ms, at, `${end}: nothing changed, so no new time`);
    assert.equal(readFileSync(file, "utf8"), before, `${end}: the file is untouched`);
  }
});
