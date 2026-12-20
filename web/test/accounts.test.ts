import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { accountName, clock, autoPick, blockOf, blockText, blockWithReset, fullName, usageLine } from "../src/lib/accounts.ts";
import type { Quota, QuotaAccount } from "../src/fixtures/data.ts";

const acc = (over: Partial<QuotaAccount> = {}): QuotaAccount => ({
  home: "/h",
  quotaLimited: false,
  loginState: "ok",
  identity: null,
  activeSessions: 0,
  loginPane: null,
  manualPercent: null,
  fiveResetsAt_sec: null,
  weekResetsAt_sec: null,
  block: null,
  ...over,
});
const q = (key: string, over: Partial<Quota> = {}): Quota => {
  const [agent, id] = key.split(":") as [Quota["agent"], string | undefined];
  return { key, agent, accountId: id ?? null, accountLabel: id ? id.toUpperCase() : null, five: null, week: null, threshold: 90, standby: false, source: "none", updatedAt: null, expires: null, ...over };
};

describe("account words", () => {
  it("names the own login Mặc định and an account by its label", () => {
    assert.equal(accountName(q("claude")), "Mặc định");
    assert.equal(fullName(q("claude:b")), "Claude - B");
  });

  it("says each block in Vietnamese, with the window and its reset", () => {
    assert.equal(blockText({ code: "standby" }), "Đang Standby");
    assert.equal(blockText({ code: "over-threshold", window: "fiveHour", percent: 52, threshold: 50 }), "5 giờ 52% ≥ ngưỡng 50%");
    assert.equal(blockText({ code: "over-threshold", window: "sevenDay", percent: 96, threshold: 80 }), "Tuần 96% ≥ ngưỡng 80%");
    assert.equal(blockText({ code: "logged-out" }), "Hết đăng nhập");
    assert.equal(blockText({ code: "weird", reason: "core said so" }), "core said so");
    assert.match(blockWithReset({ code: "standby", resetsAt_sec: 1_800_000_000 }), /^Đang Standby, đặt lại lúc (\d{2}\/\d{2} )?\d{2}:\d{2}$/);
  });

  it("a reset today is a time, another day adds the date", () => {
    const now = new Date(2026, 10, 27, 21, 0);
    assert.equal(clock(new Date(2026, 10, 27, 23, 40).getTime() / 1000, now), "23:40");
    assert.equal(clock(new Date(2026, 11, 1, 9, 5).getTime() / 1000, now), "01/12 09:05");
    assert.equal(clock(null, now), null);
  });

  it("usage line", () => {
    assert.equal(usageLine(q("claude", { five: 12, week: 31, threshold: 50 })), "5h 12% - tuần 31% - ngưỡng 50%");
    assert.equal(usageLine(q("claude")), "Chưa có số liệu");
  });
});

describe("Tự chọn", () => {
  it("takes the first login not blocked, in the core's order, and names the ones passed over", () => {
    const rows = [
      q("claude:b", { account: acc({ block: { code: "over-threshold", reason: "", window: "fiveHour", percent: 52, threshold: 50 } }) }),
      q("claude", { account: acc() }),
      q("codex", { account: acc({ block: { code: "no-reading", reason: "" } }) }),
    ];
    const pick = autoPick(rows, "claude");
    assert.equal(pick.use?.key, "claude");
    assert.deepEqual(pick.skipped.map((r) => r.key), ["claude:b"]);
    assert.equal(autoPick(rows, "codex").use, null);
  });

  it("an older core without account data: Standby or a full window blocks", () => {
    assert.deepEqual(blockOf(q("claude", { standby: true })), { code: "standby" });
    assert.equal(blockOf(q("codex", { five: 5, week: 96, threshold: 80 }))?.window, "sevenDay");
    assert.equal(blockOf(q("claude", { five: 10, threshold: 90 })), null);
  });
});
