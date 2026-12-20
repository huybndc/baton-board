import { test } from "node:test";
import assert from "node:assert/strict";
import {
  agentArgv,
  AGY_DEFAULT_MODEL,
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_REVIEW_MODEL,
  CODEX_DEFAULT_MODEL,
  CODEX_DESIGN_MODEL,
  COPILOT_DEFAULT_MODEL,
  resolveCodexModelEffort,
  resolveSessionModelEffort,
} from "../src/agents.ts";

test("agy gets --model before the prompt", () => {
  const a = agentArgv("antigravity", "x", "hi", null, null, "claude-opus-5-5-high");
  assert.deepEqual(a.slice(0, 3), ["agy", "--model", "claude-opus-5-5-high"]);
  assert.equal(a.at(-1), "hi");
});

test("agy defaults to Gemini 4 Neon (medium)", () => {
  const a = agentArgv("antigravity", "x", "hi");
  assert.equal(a[a.indexOf("--model") + 1], AGY_DEFAULT_MODEL);
  assert.equal(AGY_DEFAULT_MODEL, "gemini-4-neon-medium");
});

test("new Claude terminals default to Opus 5.5 and medium effort", () => {
  const args = agentArgv("claude", "x", "hi");
  assert.equal(args[args.indexOf("--model") + 1], CLAUDE_DEFAULT_MODEL);
  assert.equal(args[args.indexOf("--effort") + 1], "medium");
});

test("Claude review tasks default to Sonnet 5.5 (medium) unless caller specifies a model", () => {
  assert.deepEqual(resolveSessionModelEffort("claude", { review: true }), { model: CLAUDE_REVIEW_MODEL, effort: "medium" });
  assert.deepEqual(resolveSessionModelEffort("claude", { review: true, model: "claude-opus-5-5", effort: "high" }), { model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(resolveSessionModelEffort("claude", { review: false }), { model: CLAUDE_DEFAULT_MODEL, effort: "medium" });
});

test("claude gets --model and --effort", () => {
  const a = agentArgv("claude", "x", "hi", null, null, "sonnet", "high");
  assert.ok(a.includes("--model"));
  assert.equal(a[a.indexOf("--model") + 1], "sonnet");
  assert.ok(a.includes("--effort"));
  assert.equal(a[a.indexOf("--effort") + 1], "high");
  assert.equal(a.at(-1), "hi");
});

test("codex gets -m and -c model_reasoning_effort", () => {
  const a = agentArgv("codex", "x", "hi", null, null, "gpt-5.4", "medium");
  assert.deepEqual(a, ["codex", "--approve-for-me", "-m", "gpt-5.4", "-c", "model_reasoning_effort=medium", "hi"]);
});

test("codex runs with automatic approval review and defaults to gpt-6.3-astra (high)", () => {
  const a = agentArgv("codex", "x", "hi");
  assert.deepEqual(a, ["codex", "--approve-for-me", "-m", CODEX_DEFAULT_MODEL, "-c", "model_reasoning_effort=high", "hi"]);
  assert.equal(CODEX_DEFAULT_MODEL, "gpt-6.3-astra");
  assert.ok(!a.some((x) => x.includes("dangerously")));
});

test("copilot defaults to fusion without --reasoning-effort (fusion uses fusionTier in settings.json)", () => {
  const a = agentArgv("copilot", "x", "hi");
  assert.deepEqual(a, ["copilot", "--allow-all", "--model", COPILOT_DEFAULT_MODEL, "-i", "hi"]);
  assert.equal(COPILOT_DEFAULT_MODEL, "fusion");
  const withEffort = agentArgv("copilot", "x", "hi", null, null, "fusion", "high");
  assert.ok(!withEffort.includes("--reasoning-effort"));
});

test("copilot gets --model and --reasoning-effort for non-fusion models", () => {
  const a = agentArgv("copilot", "x", "hi", null, null, "claude-sonnet-4.5", "low");
  assert.deepEqual(a, ["copilot", "--allow-all", "--model", "claude-sonnet-4.5", "--reasoning-effort", "low", "-i", "hi"]);
});

test("Baton design/mockup tasks on Codex auto-select gpt-6.3-astra at high effort", () => {
  const r = resolveCodexModelEffort({
    cwd: "/home/dev/projects/baton_old",
    title: "Baton - Thiết kế mockup chi tiết phiên",
    prompt: "Vẽ mockup UI Lab",
  });
  assert.deepEqual(r, { model: CODEX_DESIGN_MODEL, effort: "high" });
  const a = agentArgv("codex", "x", "Vẽ mockup", null, null, r.model, r.effort);
  assert.deepEqual(a, ["codex", "--approve-for-me", "-m", "gpt-6.3-astra", "-c", "model_reasoning_effort=high", "Vẽ mockup"]);
});

test("non-design tasks or other repos keep caller defaults", () => {
  assert.deepEqual(
    resolveCodexModelEffort({ cwd: "/home/dev/projects/baton_old", title: "Baton - Sửa test core" }),
    { model: null, effort: null },
  );
  assert.deepEqual(
    resolveCodexModelEffort({ cwd: "/home/dev/projects/Gamma", title: "Thiết kế mockup mới" }),
    { model: null, effort: null },
  );
  assert.deepEqual(
    resolveCodexModelEffort({ cwd: "/home/dev/projects/baton_old", title: "Thiết kế mockup", model: "gpt-6.1-sol", effort: "medium" }),
    { model: "gpt-6.1-sol", effort: "medium" },
  );
});
