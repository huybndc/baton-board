import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { measuredQuotas, pickQuickQuotas, quickTone, quickToneClass, windowFillPct, windowShortText, windowTone } from "../src/lib/quickQuota.ts";
import type { Quota } from "../src/fixtures/data.ts";

const q = (key: string, agent: Quota["agent"], five: number | null, threshold = 80): Quota => ({
  key,
  agent,
  accountId: null,
  accountLabel: null,
  five,
  week: null,
  threshold,
  standby: false,
  source: "measured",
  updatedAt: null,
  expires: null,
});

describe("quickQuota", () => {
  it("gives default text below the warning band, yellow near the threshold, none in red", () => {
    assert.equal(quickToneClass(quickTone(q("a", "claude", 40))), "text-[var(--k-ink)]");
    assert.equal(quickToneClass(quickTone(q("a", "claude", 65))), "text-[var(--k-warn)]");
    assert.equal(quickToneClass(quickTone(q("a", "claude", 79))), "text-[var(--k-warn)]");
    assert.equal(quickToneClass(quickTone(q("a", "claude", null))), "text-[var(--k-mute)]");
    for (const t of ["over", "near", "normal", "unknown"] as const) {
      assert.doesNotMatch(quickToneClass(t), /eb5757|red/);
    }
  });

  it("leaves out accounts that reached their threshold", () => {
    const rows = pickQuickQuotas([q("c1", "claude", 42), q("gpt", "codex", 86), q("ag", "codex", 71), q("cp", "copilot", 100, 90)]);
    assert.deepEqual(rows.map((r) => r.key), ["c1", "ag"]);
  });

  it("keeps the Claude account with the most room, then the fullest usable rows", () => {
    const rows = pickQuickQuotas([q("c1", "claude", 60), q("c2", "claude", 12), q("ag", "codex", 71), q("cx", "codex", null)]);
    assert.deepEqual(rows.map((r) => r.key), ["c2", "ag", "c1", "cx"]);
  });

  it("drops Claude entirely when every Claude account is over", () => {
    const rows = pickQuickQuotas([q("c1", "claude", 90), q("ag", "codex", 10)]);
    assert.deepEqual(rows.map((r) => r.key), ["ag"]);
  });

  it("drops agents whose quota cannot be measured (Antigravity, Copilot)", () => {
    const rows = measuredQuotas([q("c1", "claude", 5), q("ag", "antigravity", null), q("cx", "codex", 9), q("cp", "copilot", null)]);
    assert.deepEqual(rows.map((r) => r.key), ["c1", "cx"]);
    assert.deepEqual(pickQuickQuotas([q("ag", "antigravity", 10), q("c1", "claude", 5)]).map((r) => r.key), ["c1"]);
  });

  it("computes per-window tone, fill ratio, and short text for 5h and 7d bars", () => {
    assert.equal(windowTone({ kind: "fresh", pct: 24 }, 65), "normal");
    assert.equal(windowTone({ kind: "kept", pct: 51, measuredAt_ms: 1, resetsAt_sec: 9e9 }, 65), "near");
    assert.equal(windowTone({ kind: "reset", measuredAt_ms: 1 }, 100), "unknown");
    assert.equal(windowFillPct({ kind: "fresh", pct: 24 }, 65), 37);
    assert.equal(windowFillPct({ kind: "kept", pct: 51, measuredAt_ms: 1, resetsAt_sec: 9e9 }, 65), 78);
    assert.equal(windowFillPct({ kind: "fresh", pct: 120 }, 100), 100);
    assert.equal(windowFillPct({ kind: "none" }, 100), null);
    assert.equal(windowShortText({ kind: "fresh", pct: 70 }), "70%");
    assert.equal(windowShortText({ kind: "kept", pct: 51, measuredAt_ms: 1, resetsAt_sec: 9e9 }), "≥51%");
    assert.equal(windowShortText({ kind: "reset", measuredAt_ms: 1 }), "hồi");
    assert.equal(windowShortText({ kind: "none" }), "—");
  });
});
