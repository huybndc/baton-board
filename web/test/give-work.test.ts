import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { jobLine, sendWork, startHead } from "../src/lib/giveWork.ts";
import { headOptions } from "../src/lib/headPick.ts";

function capture(t: TestContext) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ sessionId: "id", kind: "dialog" });
  });
  return calls;
}

test("opening a head records its role in Baton", async t => {
  const calls = capture(t);
  await startHead("job", "title", { agent: "codex", accountId: null, why: "" });
  assert.equal(calls[0].url, "/api/sessions");
  assert.equal(calls[0].body.cwd, "/home/dev/projects/Baton");
  assert.equal(calls[0].body.role, "head");
});

test("either dialog marker routes work to chat exactly once", async t => {
  const calls = capture(t);
  await sendWork({ uid: "chat:one" }, "first");
  await sendWork({ uid: "two", kind: "dialog" }, "second");
  // Each message carries its own clientId so a resend after a lost reply is not delivered twice.
  const ids = calls.map(c => c.body.clientId);
  assert.ok(ids.every(id => typeof id === "string") && ids[0] !== ids[1]);
  assert.deepEqual(calls.map(({ url, body: { clientId: _, ...body } }) => ({ url, body })), [
    { url: "/api/chat/sessions/one/messages", body: { text: "first" } },
    { url: "/api/chat/sessions/two/messages", body: { text: "second" } },
  ]);
});

test("terminal heads still submit the job", async t => {
  const calls = capture(t);
  await sendWork({ uid: "term" }, "job");
  assert.equal(calls[0].url, "/api/terminal/term/reply");
  assert.equal(calls[0].body.submit, true);
});

test("jobLine defaults to opening child sessions autonomously", () => {
  const line = jobLine("Sửa lỗi", []);
  assert.match(line, /Không cần hỏi, mở phiên luôn/);
  assert.match(line, /tự đoán/);
});

test("headOptions lists every agent and disables blocked ones", () => {
  const opts = headOptions({
    order: ["claude", "antigravity", "codex", "copilot"],
    headOrder: ["claude", "antigravity", "codex", "copilot"],
    agents: [
      { agent: "claude", accountId: null, label: "claude", standby: false, loginState: "ok", verdict: { ok: false, reason: "full" } },
      { agent: "antigravity", accountId: null, label: "antigravity", standby: false, loginState: "ok", verdict: { ok: true } },
      { agent: "codex", accountId: null, label: "codex", standby: false, loginState: "ok", verdict: { ok: true } },
      { agent: "copilot", accountId: null, label: "copilot", standby: true, loginState: "ok", verdict: { ok: true } },
    ] as never,
  });
  assert.equal(opts.length, 4);
  assert.equal(opts.find(o => o.agent === "claude")?.pick, null);
  assert.equal(opts.find(o => o.agent === "claude")?.reason, "hết hạn mức");
  assert.equal(opts.find(o => o.agent === "antigravity")?.pick?.agent, "antigravity");
  assert.equal(opts.find(o => o.agent === "codex")?.pick?.agent, "codex");
  assert.equal(opts.find(o => o.agent === "copilot")?.pick, null);
  assert.equal(opts.find(o => o.agent === "copilot")?.reason, "tạm nghỉ");
});
