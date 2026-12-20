import { test } from "node:test";
import assert from "node:assert/strict";
import { agentArgv } from "../src/agents.ts";
import { agyModeArgs } from "../src/drivers/agy.ts";
import { codexModeSettings } from "../src/drivers/codex.ts";
import { chatMode } from "../src/chatRoutes.ts";
import { COPILOT_ACP_ARGV } from "../src/drivers.ts";
import { macArgv } from "../src/macJobs.ts";

// Huy 4/12: mọi phiên chạy qua Baton mặc định auto / allow all.
test("hộp thoại không nêu chế độ thì là auto; nêu rõ thì giữ", () => {
  assert.equal(chatMode(undefined), "auto");
  assert.equal(chatMode("lạ"), "auto");
  assert.equal(chatMode("default"), "default");
  assert.equal(chatMode("plan"), "plan");
});

test("auto của từng agent không dừng hỏi", () => {
  assert.deepEqual(agyModeArgs("auto"), ["--dangerously-skip-permissions"]);
  assert.deepEqual(agyModeArgs("default"), []);
  assert.deepEqual(codexModeSettings("auto"), { approvalPolicy: "on-request", approvalsReviewer: "auto_review" });
  assert.deepEqual(codexModeSettings("default"), { approvalPolicy: "untrusted" });
  assert.ok(COPILOT_ACP_ARGV.includes("--allow-all"));
  assert.ok(agentArgv("copilot", "x", "hi").includes("--allow-all"));
});

test("việc Mac: sửa thì auto / allow all, đọc vẫn chỉ lập kế hoạch", () => {
  assert.ok(macArgv("claude", "edit")?.join(" ").includes("--permission-mode auto"));
  assert.ok(macArgv("antigravity", "edit")?.includes("--dangerously-skip-permissions"));
  assert.ok(macArgv("claude", "read")?.includes("plan"));
  assert.ok(macArgv("antigravity", "read")?.includes("plan"));
});
