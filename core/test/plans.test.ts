import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-plans-")));
process.env.HOME = tmp;
process.env.BATON_HOME = path.join(tmp, "baton");
process.env.BATON_TMUX_SOCKET = `baton-plans-test-${process.pid}`;
process.env.BATON_LOGIN_CHECKS = "off";

const { createServer } = await import("../src/server.ts");
const { MAX_PLAN_BYTES, listPlans, parsePlan, plansDir, restorePlan, retirePlan } = await import("../src/plans.ts");

const A = "f4dae703-1111-2222-3333-444444444444";
const B = "33f378c2-3b06-4600-95f4-6feb5561c67d";
const worker = "b2feae71-2246-4a70-b618-0c0410db615d";
const plan = {
  title: "Baton · ba mục hấp thụ",
  updatedAt: "2026-12-04T10:41:00+09:00",
  note: "Không giao Claude Capped A: chưa đo lại sau giờ hồi.",
  decisions: [{ id: "q1", question: "Dùng số cũ để tự chọn?", suggest: "có", answer: null }],
  waves: [{ name: "Đợt 1", tasks: [{ id: "t1", title: "Core: số đo cuối", role: "code", sessionId: worker, waitsFor: ["q1"], done: false }] }],
};

let server: ReturnType<typeof createServer>;
let base = "";

before(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

const api = async (method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};

test("a plan as DIEU-PHOI.md writes it is read; missing optional fields get empty values", () => {
  const r = parsePlan(plan);
  assert.ok(r.ok);
  assert.deepEqual(r.plan, plan);
  const small = parsePlan({ title: "x", waves: [{ name: "Đợt 1", tasks: [{ id: "t", title: "việc" }] }] });
  assert.ok(small.ok);
  assert.deepEqual(small.plan, { title: "x", updatedAt: "", note: "", decisions: [], waves: [{ name: "Đợt 1", tasks: [{ id: "t", title: "việc", role: "", sessionId: null, waitsFor: [], done: false }] }] });
});

test("a wrong shape is refused with the field it fails on", () => {
  const bad: [unknown, RegExp][] = [
    [null, /object/],
    [{ waves: [] }, /title/],
    [{ title: "x" }, /waves/],
    [{ title: "x", waves: [{ name: "a", tasks: [{ id: "t", title: "v", done: "yes" }] }] }, /waves\[0\]\.tasks\[0\]\.done/],
    [{ title: "x", waves: [{ name: "a", tasks: [{ id: "t", title: "v", sessionId: "abc" }] }] }, /sessionId/],
    [{ title: "x", waves: [], decisions: [{ id: "q", question: "?", answer: 3 }] }, /decisions\[0\]\.answer/],
  ];
  for (const [raw, why] of bad) {
    const r = parsePlan(raw);
    assert.ok(!r.ok, JSON.stringify(raw));
    assert.match(r.error, why);
  }
});

test("no folder yet: no plans", () => {
  assert.deepEqual(listPlans(path.join(tmp, "nowhere")), []);
});

test("a broken or oversized file is an error for that plan only; other names are ignored", () => {
  mkdirSync(plansDir(), { recursive: true });
  writeFileSync(path.join(plansDir(), `${A}.json`), JSON.stringify(plan));
  writeFileSync(path.join(plansDir(), `${B}.json`), "{ half");
  writeFileSync(path.join(plansDir(), `${worker}.json`), " ".repeat(MAX_PLAN_BYTES + 1));
  writeFileSync(path.join(plansDir(), "notes.json"), "{}");
  const rows = new Map(listPlans().map((r) => [r.id, r]));
  assert.deepEqual([...rows.keys()].sort(), [A, B, worker].sort());
  assert.ok("plan" in rows.get(A)!);
  assert.match((rows.get(B) as { error: string }).error, /JSON/);
  assert.match((rows.get(worker) as { error: string }).error, /64 KB/);
  rmSync(plansDir(), { recursive: true, force: true });
});

test("PUT writes a plan that GET returns; bad id, shape and size are refused", async () => {
  assert.deepEqual((await api("GET", "/api/plans")).json, { plans: [] });
  assert.equal((await api("PUT", `/api/plans/${A}`, plan)).status, 200);
  assert.deepEqual((await api("GET", "/api/plans")).json, { plans: [{ id: A, plan }] });
  assert.equal((await api("PUT", "/api/plans/not-an-id", plan)).status, 400);
  const wrong = await api("PUT", `/api/plans/${A}`, { title: "x" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /waves/);
  const decisions = Array.from({ length: 50 }, (_, i) => ({ id: `q${i}`, question: "?".repeat(500), suggest: "s".repeat(500), answer: "a".repeat(500) }));
  assert.equal((await api("PUT", `/api/plans/${A}`, { title: "x", waves: [], decisions })).status, 413);
  assert.deepEqual((await api("GET", "/api/plans")).json.plans[0].plan, plan, "a refused write keeps the old plan");
});

test("khối: task và câu hỏi giữ trường block; thiếu thì không có", () => {
  const r = parsePlan({ title: "x", decisions: [{ id: "q", question: "?", block: "PUB" }], waves: [{ name: "Đợt 1", tasks: [{ id: "t", title: "v", block: "PUB" }, { id: "u", title: "w" }] }] });
  assert.ok(r.ok);
  assert.equal(r.plan.decisions[0].block, "PUB");
  assert.equal(r.plan.waves[0].tasks[0].block, "PUB");
  assert.equal("block" in r.plan.waves[0].tasks[1], false);
  assert.equal(parsePlan({ title: "x", waves: [{ name: "a", tasks: [{ id: "t", title: "v", block: "x".repeat(61) }] }] }).ok, false);
});

test("POST answers ghi câu trả lời vào đúng câu, giữ phần còn lại; câu lạ và kế hoạch lạ bị từ chối", async () => {
  const two = { ...plan, decisions: [...plan.decisions, { id: "q2", question: "Đổi tên?", suggest: "đổi", answer: null }] };
  assert.equal((await api("PUT", `/api/plans/${B}`, two)).status, 200);
  const r = await api("POST", `/api/plans/${B}/answers`, { answers: { q2: "đổi" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.plan.decisions.map((d: any) => d.answer), [null, "đổi"]);
  assert.equal(r.json.plan.waves[0].tasks[0].title, plan.waves[0].tasks[0].title);
  assert.equal((await api("POST", `/api/plans/${B}/answers`, { answers: { nope: "x" } })).status, 400);
  assert.equal((await api("POST", `/api/plans/${B}/answers`, { answers: { q2: "x".repeat(501) } })).status, 400);
  assert.equal((await api("POST", `/api/plans/${worker}/answers`, { answers: { q1: "có" } })).status, 404);
});

test("tắt đầu não: DELETE cất kế hoạch vào done/, bảng hết thấy; mở lại phiên thì lấy về; kế hoạch lạ 404", async () => {
  assert.equal((await api("PUT", `/api/plans/${A}`, plan)).status, 200);
  assert.equal((await api("DELETE", `/api/plans/${A}`)).status, 200);
  assert.equal(listPlans().some((p) => p.id === A), false);
  assert.equal(listPlans(path.join(plansDir(), "done")).some((p) => p.id === A), true);
  assert.equal((await api("DELETE", `/api/plans/${A}`)).status, 404);
  assert.equal(restorePlan(A), true);
  assert.equal(listPlans().some((p) => p.id === A), true);
  assert.equal(retirePlan("no-such-plan"), false);
});
