import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  footerSessionStatus,
  measuredQuotas,
  pickQuickQuotas,
  primaryRemaining,
  quickTone,
  quickToneClass,
  remainingPct,
  sortUsableQuotas,
  windowFillPct,
  windowRemainingShortText,
  windowShortText,
  windowTone,
} from "../src/lib/quickQuota.ts";
import type { Quota } from "../src/fixtures/data.ts";

const q = (key: string, agent: Quota["agent"], five: number | null, threshold = 80, week: number | null = null): Quota => ({
  key,
  agent,
  accountId: null,
  accountLabel: null,
  five,
  week,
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

  it("sorts usable accounts by remaining quota descending (most room first, unknown last)", () => {
    const rows = pickQuickQuotas([
      q("claude", "claude", null, 99, 77),
      q("claude:capped1", "claude", null, 80, 44),
      q("codex", "codex", null, 100, 16),
      q("cx-none", "codex", null, 100, null),
    ]);
    assert.deepEqual(rows.map((r) => r.key), ["codex", "claude:capped1", "claude", "cx-none"]);
  });

  it("drops Claude entirely when every Claude account is over", () => {
    const rows = pickQuickQuotas([q("c1", "claude", 90), q("ag", "codex", 10)]);
    assert.deepEqual(rows.map((r) => r.key), ["ag"]);
  });

  it("includes Antigravity when metered and drops Copilot", () => {
    const rows = measuredQuotas([
      q("c1", "claude", 5),
      q("ag", "antigravity", 3, 99, 1),
      q("cx", "codex", 9),
      q("cp", "copilot", null),
    ]);
    assert.deepEqual(rows.map((r) => r.key), ["c1", "ag", "cx"]);
    assert.deepEqual(
      pickQuickQuotas([q("ag", "antigravity", 3, 99, 1), q("c1", "claude", 5, 99, 77)]).map((r) => r.key),
      ["ag", "c1"],
    );
  });

  it("sorts popover usable rows by remaining quota descending with unmeasured accounts at the bottom", () => {
    const rows = sortUsableQuotas([
      q("claude", "claude", null, 99, 77),
      q("claude:capped1", "claude", null, 80, 44),
      q("antigravity", "antigravity", null, 99, null),
      q("antigravity:capped1", "antigravity", null, 99, null),
      q("codex", "codex", null, 100, 16),
    ]);
    assert.deepEqual(rows.map((r) => r.key), ["codex", "claude:capped1", "claude", "antigravity", "antigravity:capped1"]);
  });

  it("computes remaining percentage, window tag, and short remaining text consistently", () => {
    assert.equal(remainingPct({ kind: "fresh", pct: 16 }, 100), 84);
    assert.equal(remainingPct({ kind: "kept", pct: 77, measuredAt_ms: 1, resetsAt_sec: 9e9 }, 99), 22);
    assert.equal(remainingPct({ kind: "kept", pct: 44, measuredAt_ms: 1, resetsAt_sec: 9e9 }, 80), 36);
    assert.equal(remainingPct({ kind: "fresh", pct: 95 }, 80), 0);
    assert.equal(remainingPct({ kind: "reset", measuredAt_ms: 1 }, 80), 80);
    assert.equal(remainingPct({ kind: "none" }, 80), null);
    assert.equal(windowRemainingShortText({ kind: "fresh", pct: 16 }, 100), "84%");
    assert.equal(windowRemainingShortText({ kind: "kept", pct: 77, measuredAt_ms: 1, resetsAt_sec: 9e9 }, 99), "≤22%");
    assert.equal(windowRemainingShortText({ kind: "reset", measuredAt_ms: 1 }, 80), "hồi");
    assert.equal(windowRemainingShortText({ kind: "none" }, 80), "—");
    assert.deepEqual(primaryRemaining(q("ag", "antigravity", 3, 100, 1)), { tag: "7n", pct: 99 });
    assert.deepEqual(primaryRemaining(q("c1", "claude", 20, 100, null)), { tag: "5h", pct: 80 });
    assert.equal(primaryRemaining(q("ag2", "antigravity", null, 100, null)), null);
  });

  it("prioritizes footer session status: error -> review -> running -> hidden", () => {
    assert.equal(footerSessionStatus([{ uid: "1", dir: "Baton", status: "idle" }]), null);
    assert.deepEqual(
      footerSessionStatus([{ uid: "1", dir: "brotato-mods", status: "running" }]),
      { kind: "running", count: 1, label: "1 đang chạy - brotato-mods", uid: "1" },
    );
    assert.deepEqual(
      footerSessionStatus([
        { uid: "1", dir: "brotato-mods", status: "running" },
        { uid: "2", dir: "Beta", status: "review" },
      ]),
      { kind: "review", count: 1, label: "1 chờ duyệt - Beta", uid: "2" },
    );
    assert.deepEqual(
      footerSessionStatus([
        { uid: "1", dir: "Beta", status: "review" },
        { uid: "2", dir: "Alpha", status: "error" },
      ]),
      { kind: "error", count: 1, label: "1 lỗi - Alpha", uid: "2" },
    );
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
