import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const home = mkdtempSync(path.join(os.tmpdir(), "baton-autopick-"));
process.env.BATON_HOME = home;
// a second Antigravity account is only read on WSL
process.env.BATON_KERNEL_RELEASE = "6.6.0-microsoft-standard-WSL2";
const { autoPick, loadPolicy } = await import("../src/policy.ts");
const { writeReading } = await import("../src/quota.ts");
const { quotaFile } = await import("../src/accounts.ts");

const NOW = new Date("2026-12-05T10:00:00Z");
const now_ms = NOW.getTime();
let n = 0;

/** A policy and its own quota file; `readings` are [agent, percent, minutes ago]. */
function setup(agents: Record<string, unknown>, readings: [("claude" | "codex"), number, number][] = [], extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(home, `p${n++}-`));
  process.env.BATON_HOME = dir;
  const file = path.join(dir, "policy.json");
  writeFileSync(file, JSON.stringify({ agents: { antigravity: { standby: true }, ...agents }, ...extra }));
  for (const [agent, pct, ago] of readings) {
    writeReading(agent, { fiveHour: { usedPercentage: pct, resetsAt_sec: Math.round(now_ms / 1000) + 3600 }, sevenDay: null }, now_ms - ago * 60_000);
  }
  return loadPolicy(file);
}

describe("autoPick: Baton chọn agent khi caller không nêu", () => {
  it("việc thường → Codex khi quota đo mới dưới ngưỡng", () => {
    const p = autoPick("worker", { policy: setup({ codex: { threshold: 80 } }, [["codex", 30, 5]]), now: NOW });
    assert.ok(p.ok);
    assert.equal(p.agent, "codex");
    assert.match(p.reason, /việc thường → codex: quota 30% dưới ngưỡng 80%/);
  });

  it("việc khó và review → Claude", () => {
    const policy = setup({}, [["claude", 20, 5], ["codex", 10, 5]]);
    for (const role of ["hard", "review"] as const) {
      const p = autoPick(role, { policy, now: NOW });
      assert.ok(p.ok);
      assert.equal(p.agent, "claude");
    }
  });

  it("điều phối → Copilot", () => {
    const p = autoPick("head", { policy: setup({ copilot: { manualPercent: 0 } }), now: NOW });
    assert.ok(p.ok);
    assert.equal(p.agent, "copilot");
  });

  it("Codex quá ngưỡng thì bỏ qua và ghi lý do; quota chưa rõ không được coi là 0%", () => {
    const p = autoPick("worker", { policy: setup({ codex: { threshold: 80 }, copilot: { manualPercent: 10 } }, [["codex", 90, 5]]), now: NOW });
    assert.ok(p.ok);
    // Claude's quota is unknown, so the known 10% on Copilot wins over it
    assert.equal(p.agent, "copilot");
    const codex = p.considered.find((c) => c.agent === "codex")!;
    assert.deepEqual([codex.ok, codex.code, codex.usedPercent], [false, "over-threshold", 90]);
    const claude = p.considered.find((c) => c.agent === "claude")!;
    assert.deepEqual([claude.ok, claude.quota, claude.usedPercent], [true, "unknown", null]);
    assert.match(p.reason, /bỏ qua antigravity \(standby\), codex \(over-threshold\), claude \(quota chưa rõ\)/);
  });

  it("số đo cũ không thành 0%: Codex đo 10% từ 2 giờ trước vẫn cần số đo mới", () => {
    const p = autoPick("worker", { policy: setup({}, [["codex", 10, 120]]), now: NOW });
    assert.ok(p.ok);
    assert.equal(p.agent, "claude");
    assert.equal(p.considered.find((c) => c.agent === "codex")!.code, "no-reading");
    assert.match(p.reason, /quota chưa rõ, không tính là 0%/);
  });

  it("Antigravity đang standby thì không nhận việc mới", () => {
    const p = autoPick("worker", { policy: setup({}), now: NOW, agents: ["antigravity"] });
    assert.equal(p.ok, false);
    assert.equal(p.status, 409);
    assert.equal(p.considered[0].code, "standby");
    const q = autoPick("worker", { policy: setup({ copilot: { manualPercent: 0 } }, [["codex", 95, 5], ["claude", 95, 5]]), now: NOW });
    assert.ok(q.ok);
    assert.equal(q.agent, "copilot");
    assert.equal(q.considered.find((c) => c.agent === "antigravity")!.code, "standby");
  });

  it("hết tạm nghỉ thì Agy đứng trước Codex (Huy 1/12); đầu não vẫn Copilot trước", () => {
    const policy = setup({ antigravity: { manualPercent: 10 }, copilot: { manualPercent: 0 } }, [["codex", 5, 5], ["claude", 5, 5]]);
    for (const [role, agent] of [["worker", "antigravity"], ["head", "copilot"], ["hard", "claude"]] as const) {
      const p = autoPick(role, { policy, now: NOW });
      assert.ok(p.ok);
      assert.equal(p.agent, agent, role);
    }
    for (const role of ["worker", "hard", "head"] as const) {
      const order = policy.roleOrder[role];
      assert.ok(order.indexOf("antigravity") < order.indexOf("codex"), role);
    }
  });

  it("review excludes Codex even if configured first or the only login with quota", () => {
    assert.deepEqual(setup({}).roleOrder.review, ["claude", "antigravity", "copilot"]);
    const policy = setup({ claude: { standby: true }, copilot: { standby: true } }, [["codex", 1, 0]],
      { roleOrder: { review: ["codex", "copilot", "claude"] } });
    assert.deepEqual(policy.roleOrder.review, ["copilot", "claude", "antigravity"]);
    const pick = autoPick("review", { policy, now: NOW });
    assert.equal(pick.ok, false);
    assert.ok(!pick.considered.some(c => c.agent === "codex"));
  });

  it("roleOrder trong cài đặt thay thứ tự mặc định", () => {
    const policy = setup({}, [["claude", 5, 5], ["codex", 5, 5]], { roleOrder: { worker: ["claude"] } });
    assert.deepEqual(policy.roleOrder.worker, ["claude", "antigravity", "codex", "copilot"]);
    const p = autoPick("worker", { policy, now: NOW });
    assert.ok(p.ok);
    assert.equal(p.agent, "claude");
  });

  const reset = (min: number) => Math.round(now_ms / 1000) + min * 60;
  /** a reading with both windows: percent used in 5h and in the week, measured `ago` minutes back */
  const read = (agent: "claude" | "codex", five: number, week: number, ago: number, file?: string) =>
    writeReading(agent, { fiveHour: { usedPercentage: five, resetsAt_sec: reset(60) }, sevenDay: { usedPercentage: week, resetsAt_sec: reset(3 * 24 * 60) } }, now_ms - ago * 60_000, file);

  it("cửa sổ 5 giờ và cửa sổ tuần đều chặn, mỗi cái riêng", () => {
    for (const [five, week, window] of [[85, 10, "fiveHour"], [10, 85, "sevenDay"]] as const) {
      const policy = setup({ codex: { threshold: 80 } });
      read("codex", five, week, 5);
      read("claude", 20, 20, 5);
      const p = autoPick("worker", { policy, now: NOW });
      assert.ok(p.ok);
      assert.equal(p.agent, "claude", `codex is held back by its ${window} window`);
      const skip = p.skips.find((s) => s.key === "codex")!;
      assert.deepEqual([skip.code, skip.window, skip.percent], ["over-threshold", window, 85]);
      assert.match(p.reason, /việc thường → claude: quota 20% dưới ngưỡng 90%; bỏ qua antigravity \(standby\), codex \(over-threshold\)/);
    }
  });

  it("Codex không vượt trần 80% dù cài đặt ghi ngưỡng cao hơn", () => {
    const policy = setup({ codex: { threshold: 95 } });
    assert.equal(policy.rules.codex.threshold, 80);
    read("codex", 82, 40, 5);
    const p = autoPick("worker", { policy, now: NOW, agents: ["codex"] });
    assert.equal(p.ok, false);
    assert.deepEqual([p.considered[0].code, p.considered[0].threshold, p.considered[0].usedPercent], ["over-threshold", 80, 82]);
    read("codex", 79, 40, 5);
    const q = autoPick("worker", { policy, now: NOW, agents: ["codex"] });
    assert.ok(q.ok);
    assert.match(q.reason, /quota 79% dưới ngưỡng 80%/);
  });

  it("tài khoản Claude hạn chế quota: mặc định ngưỡng 50%, ngưỡng riêng (như capped-2 65%) được giữ", () => {
    const dir = mkdtempSync(path.join(home, "acct-"));
    const limited = path.join(dir, "limited");
    const capped1 = path.join(dir, "capped1");
    mkdirSync(limited);
    mkdirSync(capped1);
    const accounts = [{ agent: "claude" }, { agent: "claude", id: "limited", home: limited }, { agent: "claude", id: "capped-2", home: capped1 }];
    const policy = setup({ claude: { standby: true }, "claude:capped-2": { threshold: 65 } }, [], { accounts });
    const login = (id: string) => policy.logins.claude.find((l) => l.accountId === id)!;
    assert.deepEqual([policy.rules["claude:limited"].threshold, policy.rules["claude:capped-2"].threshold], [50, 65]);
    read("claude", 55, 20, 5, quotaFile(login("limited")));
    read("claude", 60, 30, 5, quotaFile(login("capped-2")));
    const p = autoPick("hard", { policy, now: NOW });
    assert.ok(p.ok);
    assert.equal(p.key, "claude:capped-2");
    assert.deepEqual(p.skips.filter((s) => s.key.startsWith("claude")).map((s) => [s.key, s.code]), [["claude", "standby"], ["claude:limited", "over-threshold"]]);
    assert.match(p.reason, /việc khó → claude:capped-2: quota 60% dưới ngưỡng 65%/);
    read("claude", 70, 30, 5, quotaFile(login("capped-2")));
    const q = autoPick("hard", { policy, now: NOW, agents: ["claude"] });
    assert.equal(q.ok, false);
    assert.equal(q.considered.find((c) => c.key === "claude:capped-2")!.code, "over-threshold");
  });

  it("số đo cũ: quá ngưỡng mà cửa sổ chưa reset vẫn chặn; dưới ngưỡng thì là 'chưa rõ', không phải 0%", () => {
    const policy = setup({ claude: { threshold: 60 }, copilot: { manualPercent: 20 } });
    read("claude", 70, 30, 120);
    read("codex", 70, 30, 120);
    const p = autoPick("hard", { policy, now: NOW });
    assert.ok(p.ok);
    assert.equal(p.agent, "copilot");
    const claude = p.considered.find((c) => c.agent === "claude")!;
    assert.deepEqual([claude.ok, claude.code, claude.usedPercent], [false, "over-threshold-stale", 70]);
    assert.equal(p.considered.find((c) => c.agent === "codex")!.code, "no-reading");

    const q = autoPick("hard", { policy: setup({}), now: NOW, agents: ["claude"] });
    read("claude", 10, 5, 120);
    const r = autoPick("hard", { policy: setup({}), now: NOW, agents: ["claude"] });
    for (const x of [q, r]) {
      assert.ok(x.ok);
      const c = x.considered[0];
      assert.deepEqual([c.quota, c.usedPercent, c.source], ["unknown", null, "none"]);
      assert.match(x.reason, /quota chưa rõ, không tính là 0%/);
    }
  });

  it("cả hai tài khoản Antigravity standby thì không nhận việc mới, có lý do cho từng tài khoản", () => {
    const capped1 = mkdtempSync(path.join(home, "agy-"));
    const policy = setup({ "antigravity:capped-2": { standby: true } }, [], { accounts: [{ agent: "antigravity" }, { agent: "antigravity", id: "capped-2", home: capped1 }] });
    assert.deepEqual(policy.logins.antigravity.map((l) => l.key), ["antigravity", "antigravity:capped-2"]);
    for (const role of ["worker", "hard", "review", "head"] as const) {
      const p = autoPick(role, { policy, now: NOW, agents: ["antigravity"] });
      assert.equal(p.ok, false);
      assert.deepEqual(p.considered.map((c) => [c.key, c.code]), [["antigravity", "standby"], ["antigravity:capped-2", "standby"]]);
      assert.match(p.ok ? "" : p.error, /antigravity is on Standby; antigravity:capped-2 is on Standby/);
    }
  });
  it("tài khoản vừa báo hết quota bị bỏ tới giờ hồi, dù quota nhập tay là 0%", async () => {
    const { recordQuotaHit } = await import("../src/quotaHits.ts");
    const policy = setup({ antigravity: { standby: false, manualPercent: 0, threshold: 100 }, copilot: { manualPercent: 10 } }, [["codex", 10, 5]], { roleOrder: { review: ["antigravity", "codex", "copilot"] } });
    recordQuotaHit("antigravity", Math.round(now_ms / 1000) + 37 * 3600, "test", now_ms);
    const p = autoPick("review", { policy, now: NOW });
    assert.equal(p.ok && p.agent, "copilot");
    const agy = p.considered.find((c) => c.agent === "antigravity");
    assert.equal(agy?.ok, false);
    assert.equal(agy?.code, "quota-hit");
    const later = autoPick("review", { policy, now: new Date(now_ms + 38 * 3600_000) });
    assert.equal(later.ok && later.agent, "antigravity");
  });
  it("thông báo thiếu giờ hồi không rút ngắn giờ đã biết; giờ hồi muộn hơn từ nguồn khác được giữ", async () => {
    const { recordQuotaHit, activeQuotaHit } = await import("../src/quotaHits.ts");
    setup({}, []);
    const t0 = now_ms;
    recordQuotaHit("claude", Math.round(t0 / 1000) + 37 * 3600, "job", t0);
    recordQuotaHit("claude", null, "job", t0 + 60_000);
    assert.equal(activeQuotaHit("claude", t0)?.until_ms, t0 + 37 * 3600_000);
    // a guessed hour gives way to a reset the agent names later
    recordQuotaHit("copilot", null, "job", t0);
    recordQuotaHit("copilot", Math.round(t0 / 1000) + 5 * 3600, "job", t0 + 60_000);
    assert.equal(activeQuotaHit("copilot", t0)?.until_ms, t0 + 5 * 3600_000);
    // one job said an hour, a later one on the same login says 37 hours: the later reset holds
    recordQuotaHit("codex", Math.round(t0 / 1000) + 3600, "job 1", t0);
    recordQuotaHit("codex", Math.round(t0 / 1000) + 37 * 3600, "job 2", t0 + 60_000);
    assert.equal(activeQuotaHit("codex", t0 + 2 * 3600_000)?.until_ms, t0 + 37 * 3600_000);
    // a guessed hour gives way to an earlier named reset too
    recordQuotaHit("claude:x", null, "job 1", t0);
    recordQuotaHit("claude:x", Math.round(t0 / 1000) + 600, "job 2", t0 + 60_000);
    assert.equal(activeQuotaHit("claude:x", t0)?.until_ms, t0 + 600_000);
    // an earlier named reset does not cut a later one short
    recordQuotaHit("codex", Math.round(t0 / 1000) + 3600, "job 3", t0 + 120_000);
    assert.equal(activeQuotaHit("codex", t0)?.until_ms, t0 + 37 * 3600_000);
  });
  it("tài khoản được gọi đích danh vẫn mở được dù đã báo hết quota", async () => {
    const { recordQuotaHit } = await import("../src/quotaHits.ts");
    const { pickLogin } = await import("../src/policy.ts");
    const policy = setup({ antigravity: { standby: false, manualPercent: 0, threshold: 100 } }, []);
    recordQuotaHit("antigravity", Math.round(now_ms / 1000) + 3600, "test", now_ms);
    assert.equal(pickLogin("antigravity", null, policy, NOW).ok, false);
    assert.equal(pickLogin("antigravity", "default", policy, NOW).ok, true);
  });
  it("tài khoản do route tự điền (job Mac) không được tính là gọi đích danh", async () => {
    const { recordQuotaHit } = await import("../src/quotaHits.ts");
    const { pickLogin } = await import("../src/policy.ts");
    const policy = setup({ antigravity: { standby: false, manualPercent: 0, threshold: 100 }, claude: { threshold: 100 } }, [["claude", 10, 5]], { roleOrder: { worker: ["antigravity", "claude"] } });
    recordQuotaHit("antigravity", Math.round(now_ms / 1000) + 3600, "test", now_ms);
    assert.equal(pickLogin("antigravity", "default", policy, NOW, false).ok, false);
    const p = autoPick("worker", { policy, now: NOW, account: "default", onPurpose: false });
    assert.equal(p.ok && p.agent, "claude");
  });
});
