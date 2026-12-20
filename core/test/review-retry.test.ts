import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewAnswer } from "../src/conductorHost.ts";

test("malformed review is logged and asked once more with all original criteria", async () => {
  const prompts: string[] = [], logs: string[] = [];
  const result = await reviewAnswer("original", ["a"], async prompt => {
    prompts.push(prompt);
    return prompts.length === 1 ? "" : '{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"read"}]}';
  }, raw => logs.push(raw));
  assert.equal("pass" in result && result.pass, true);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /original/);
  assert.match(prompts[1], /a/);
  assert.deepEqual(logs, ["", '{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"read"}]}']);
});

test("two invalid answers stop; a real negative verdict is never retried", async () => {
  let calls = 0;
  assert.ok("error" in await reviewAnswer("original", ["a"], async () => {calls++; return "hook error";}, () => {}));
  assert.equal(calls, 2);
  calls = 0;
  const result = await reviewAnswer("original", ["a"], async () => {calls++; return '{"pass":false,"criteria":[{"item":"a","pass":false,"evidence":"missing"}]}';}, () => {});
  assert.equal(calls, 1);
  assert.equal("pass" in result && result.pass, false);
});

test("reviewers follow the policy order, excluding Codex and the worker; a quota answer moves on without a retry", async () => {
  const { reviewOrder, reviewInOrder } = await import("../src/conductorHost.ts");
  assert.deepEqual(reviewOrder(["antigravity", "copilot", "codex", "claude"], "copilot"), ["antigravity", "claude"]);
  const eligible = reviewOrder(["codex", "claude", "copilot"], "claude");
  const unavailable = await reviewInOrder(eligible, ["a"], "p", agent => {
    assert.equal(agent, "copilot");
    return { ok: false, error: "over threshold" };
  }, async () => assert.fail("no eligible reviewer"));
  assert.match("error" in unavailable ? unavailable.error : "", /hạn mức/);
  const asked: string[] = [];
  const verdict = await reviewInOrder(["antigravity", "copilot", "codex"], ["a"], "p", (agent) => agent === "codex" ? { ok: false, error: "codex over threshold" } : { ok: true }, async (agent) => {
    asked.push(agent);
    if (agent === "antigravity") return "Error: Individual quota reached. Try again later.";
    return '{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"read"}]}';
  });
  assert.deepEqual(asked, ["antigravity", "copilot"]);
  assert.equal("pass" in verdict && verdict.pass, true);
  // the same notices that block a login in a job move the reviewer on, and a write-up about one does not
  const { isQuotaAnswer } = await import("../src/screen.ts");
  for (const notice of ["You've hit your limit · resets 3pm", "Error: out of credits", "Individual quota reached. Resets in 2h."]) {
    assert.equal(isQuotaAnswer(notice), true, notice);
    const seen: string[] = [];
    await reviewInOrder(["claude", "copilot"], ["a"], "p", () => ({ ok: true }), async (agent) => { seen.push(agent); return agent === "claude" ? notice : '{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"read"}]}'; });
    assert.deepEqual(seen, ["claude", "copilot"], notice);
  }
  assert.equal(isQuotaAnswer(`Cách xử lý lỗi "Individual quota reached": ${"đọc giờ hồi rồi chặn tài khoản. ".repeat(20)}`), false);
  // a short how-to that names the notice is not the notice; a terse rate-limit line is
  assert.equal(isQuotaAnswer("Khi CLI báo Individual quota reached, hãy đợi rồi thử lại."), false);
  assert.equal(isQuotaAnswer('"Individual quota reached" nghĩa là tài khoản cần đợi.'), false);
  for (const notice of ["Rate limit. Please try again later.", "■ You've hit your usage limit.", "Bạn đã hết quota.", "⚠️ Individual quota reached."]) {
    assert.equal(isQuotaAnswer(notice), true, notice);
    const seen: string[] = [];
    await reviewInOrder(["claude", "copilot"], ["a"], "p", () => ({ ok: true }), async (agent) => { seen.push(agent); return agent === "claude" ? notice : '{"pass":true,"criteria":[{"item":"a","pass":true,"evidence":"read"}]}'; });
    assert.deepEqual(seen, ["claude", "copilot"], notice);
  }
  const { isQuotaText } = await import("../src/screen.ts");
  assert.equal(isQuotaText("Tài khoản chưa hết quota"), false);
  assert.equal(isQuotaText("Tài khoản không hết hạn mức"), false);
  const none = await reviewInOrder(["antigravity"], ["a"], "p", () => ({ ok: true }), async () => { throw new Error("usage limit reached"); });
  assert.match("error" in none ? none.error : "", /usage limit/);
});
