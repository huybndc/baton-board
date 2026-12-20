import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyScreen } from "../src/screen.ts";

// Installed Claude/Codex CLI messages, Baton agy job stderr, Copilot runtime.node (1.0.125).
const notices = [
  "You're out of usage credits. /model to switch models.",
  "■ You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits, or try again at 3:40 PM.",
  "Error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h39m23s.",
  "You've run out of your AI credits. Manage budget: https://github.com/settings/copilot/features",
  "You've reached your weekly rate limit.",
  "No remaining quota for premium requests",
];

test("CLI limits survive ANSI, but drafts, tool output, explanations and live retries do not count", () => {
  for (const message of notices) {
    const screen = "\x1b[31m" + message + "\x1b[0m\n❯";
    assert.equal(classifyScreen(screen).attention, "quota", message);
    for (const input of ["❯ " + message, "❯ example\n" + message + "\n>", "● " + message,
      "Example: " + message, message + " is an example", message + "\nesc to interrupt"]) {
      assert.notEqual(classifyScreen(input).attention, "quota", input);
    }
  }
  assert.equal(classifyScreen(notices[2], 1000).quotaResetsAt_sec, 9564);
  assert.equal(classifyScreen("You've reached the spending limit for this session. Start a new session to continue.").attention, null);
});

import { progress, reportedState, safeRecoveryUsage, stallTimeout } from "../src/stall.ts";

test("silence only counts within a continuous working turn; recovery resets the clock", () => {
  const ms = stallTimeout(2);
  assert.equal(ms, 120000);
  for (const bad of [null, 0, -1, NaN, Infinity, "1"]) assert.equal(stallTimeout(bad), 300000);
  const first = progress(undefined, "working", "⠇ Thinking (1s) esc to interrupt", 100);
  const next = progress(first, "working", "⠋ Thinking (30s) esc to interrupt", 30000);
  assert.equal(reportedState("working", next?.at, 120099, ms), "working");
  assert.equal(reportedState("working", next?.at, 120100, ms), "co-the-treo");
  assert.equal(progress(next, "working", "new text", 120101)?.at, 120101);
  for (const state of ["idle", "waiting", "closed", "interrupted"]) {
    assert.equal(progress(next, state, "same", 500000), undefined);
    assert.equal(reportedState(state, 1, 500000, ms), state);
  }
  assert.equal(reportedState("working", undefined, 999999, ms), "working");
  assert.equal(progress(first, "working", first!.screen, 1)?.at, 1);
});

test("quotaLimited recovery requires two measured windows below the 80% start margin", () => {
  for (const n of [null, -1, 80, 83, 85, 100, NaN]) {
    assert.equal(safeRecoveryUsage(true, n, 0), false);
    assert.equal(safeRecoveryUsage(true, 0, n), false);
  }
  assert.equal(safeRecoveryUsage(true, 79.9, 0), true);
  assert.equal(safeRecoveryUsage(false, null, null), true);
});
