import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { classifyScreen } from "../src/screen.ts";
import { resolveQuotaAttention } from "../src/sessions.ts";
import { claudeLastTurn } from "../src/transcript.ts";
import { claudeProjectDir } from "../src/paths.ts";

describe("quota detection in classifyScreen", () => {
  it("detects Antigravity individual quota reached with reset duration", () => {
    const raw = [
      "● Bash(npm test)",
      "  ✓ 12 tests passed",
      "⚠ Individual quota reached for gemini-3.5-pro. Resets in 1h51m0s",
      "❯ ",
    ].join("\n");
    const now = 1_764_300_000_000;
    const st = classifyScreen(raw, now);
    assert.equal(st.attention, "quota");
    assert.equal(st.busy, false);
    assert.equal(st.quotaResetsAt_sec, Math.floor(now / 1000) + 3600 + 51 * 60);
  });

  it("detects Claude quota limit message", () => {
    const raw = [
      "You've hit your limit · resets 1am (Asia/Seoul)",
      "❯ ",
    ].join("\n");
    const st = classifyScreen(raw);
    assert.equal(st.attention, "quota");
    assert.equal(st.busy, false);
  });

  it("detects Claude Interrupted screen from quota_guard Escape", () => {
    const raw = [
      "● Edit(src/index.ts)",
      "  ⎿ Interrupted · What should Claude do instead?",
      "❯ ",
    ].join("\n");
    const st = classifyScreen(raw);
    assert.equal(st.busy, false);
    assert.equal(st.interrupted, true);
    assert.equal(st.attention, null);
  });

  it("clears quota/interrupted when agent is actively running again", () => {
    const raw = [
      "  ⎿ Interrupted · What should Claude do instead?",
      "● Reading files… (4s · ↓ 120 tokens)",
      "  esc to interrupt",
    ].join("\n");
    const st = classifyScreen(raw);
    assert.equal(st.busy, true);
    assert.equal(st.attention, null);
    assert.equal(st.interrupted, false);
  });
});

describe("zero-token handoff extraction from Claude transcript", () => {
  it("extracts last user prompt and last assistant message", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "baton-handoff-"));
    try {
      const cwd = "/home/dev/projects/Demo";
      const sid = "22222222-2222-2222-2222-222222222222";
      const dir = claudeProjectDir(cwd, home);
      mkdirSync(dir, { recursive: true });
      const lines = [
        JSON.stringify({ type: "user", message: { content: "Triển khai hướng A: MCP prompting-catalog" } }),
        JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Đã tạo server.ts và đang viết test." }] } }),
        JSON.stringify({ type: "user", message: { content: "[Request interrupted by user]" } }),
      ];
      writeFileSync(path.join(dir, `${sid}.jsonl`), lines.join("\n"));
      const turn = claudeLastTurn(sid, cwd, home);
      assert.equal(turn.lastUser, "Triển khai hướng A: MCP prompting-catalog");
      assert.equal(turn.lastAssistant, "Đã tạo server.ts và đang viết test.");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("resolveQuotaAttention persistence", () => {
  it("marks Interrupted + over-threshold as quota, keeps it after reset, clears when busy", () => {
    const t0 = 1_764_300_000_000;
    const resetSec = Math.floor(t0 / 1000) + 1800;
    const interruptedScreen = classifyScreen("  ⎿ Interrupted · What should Claude do instead?\n❯ ", t0);

    // 1. Over-threshold + interrupted => quota + persisted
    const r1 = resolveQuotaAttention(
      interruptedScreen,
      null,
      { key: "claude:capped-2", overThreshold: true, resetsAt_sec: resetSec },
      t0,
    );
    assert.equal(r1.attention, "quota");
    assert.equal(r1.quotaResetsAt_sec, resetSec);
    assert.ok(r1.nextStopped);

    // 2. Later, after quota reset (overThreshold=false, screen idle), still stays quota!
    const idleScreen = classifyScreen("❯ ", t0 + 3600_000);
    const r2 = resolveQuotaAttention(
      idleScreen,
      r1.nextStopped,
      { key: "claude:capped-2", overThreshold: false, resetsAt_sec: null },
      t0 + 3600_000,
    );
    assert.equal(r2.attention, "quota");
    assert.equal(r2.quotaResetsAt_sec, resetSec);

    // 3. Once session starts running again, quotaStopped clears
    const busyScreen = classifyScreen("● Working… (2s · ↓ 50 tokens)\n  esc to interrupt", t0 + 3700_000);
    const r3 = resolveQuotaAttention(
      busyScreen,
      r2.nextStopped,
      { key: "claude:capped-2", overThreshold: false, resetsAt_sec: null },
      t0 + 3700_000,
    );
    assert.equal(r3.attention, null);
    assert.equal(r3.nextStopped, null);
  });

  it("does not mark Interrupted as quota when account is under threshold", () => {
    const st = classifyScreen("  ⎿ Interrupted · What should Claude do instead?\n❯ ");
    const r = resolveQuotaAttention(st, null, { key: "claude", overThreshold: false, resetsAt_sec: null });
    assert.equal(r.attention, null);
    assert.equal(r.nextStopped, null);
  });
});

describe("mutation: relative reset duration boundaries", () => {
  it("combines multi-digit days, hours, minutes and seconds with whitespace", async () => {
    const { parseQuotaResetSec } = await import("../src/screen.ts");
    assert.equal(parseQuotaResetSec("reset  in  12  d  13  h  14  m  15  s", 1999), 1 + 12 * 86400 + 13 * 3600 + 14 * 60 + 15);
    assert.equal(parseQuotaResetSec("resets in 12d13h14m15s", 1999), 1 + 12 * 86400 + 13 * 3600 + 14 * 60 + 15);
  });
  it("accepts each unit on its own and permits omitted later units", async () => {
    const { parseQuotaResetSec } = await import("../src/screen.ts");
    for (const [text, seconds] of [["12d", 12 * 86400], ["13h", 13 * 3600], ["14m", 14 * 60], ["15s", 15]] as const) {
      assert.equal(parseQuotaResetSec(`resets in ${text}`, 999), seconds);
    }
  });
  it("rejects missing or zero durations", async () => {
    const { parseQuotaResetSec } = await import("../src/screen.ts");
    for (const text of ["no reset notice", "resets in ", "resets in 0s", "resets in 0d0h0m0s", "resets in words"]) {
      assert.equal(parseQuotaResetSec(text, 123456), null);
    }
  });
});
