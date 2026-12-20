// Conductor reviewers run read-only: agy must stay in plan mode yet be allowed to run commands (2026-12-09).
import { test } from "node:test";
import assert from "node:assert/strict";
const { printArgv } = await import("../src/jobs.ts");

test("read-only agy review: plan mode and auto-approved commands", () => {
  const a = printArgv("antigravity", "review", undefined, true)!;
  assert.deepEqual(a.slice(a.indexOf("--mode"), a.indexOf("--mode") + 2), ["--mode", "plan"]);
  assert.ok(a.includes("--dangerously-skip-permissions"));
});

test("read-only claude review stays in plan mode", () => {
  const a = printArgv("claude", "review", undefined, true)!;
  assert.equal(a[a.indexOf("--permission-mode") + 1], "plan");
});
