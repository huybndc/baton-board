import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { headOptions, pickHead } from "../src/lib/headPick.ts";
import type { BatonStatusAgent, BatonStatusResponse } from "../src/lib/batonApi.ts";

const row = (agent: BatonStatusAgent["agent"], ok: boolean, extra: Partial<BatonStatusAgent> = {}): BatonStatusAgent => ({
  agent, accountId: null, usedPercent: null, source: "none", verdict: ok ? { ok } : { ok, reason: "đã dùng 85% (ngưỡng 80%)" }, ...extra,
});
const status = (agents: BatonStatusAgent[], headOrder?: BatonStatusResponse["headOrder"]): BatonStatusResponse => ({
  order: ["claude", "antigravity", "codex", "copilot"], headOrder, agents,
});

describe("pickHead: chọn agent làm đầu não theo thứ tự trong cài đặt và hạn mức", () => {
  it("lấy agent đầu tiên trong headOrder còn dùng được", () => {
    const p = pickHead(status([row("claude", true), row("copilot", true), row("antigravity", true)], ["copilot", "antigravity", "claude", "codex"]));
    assert.equal(p?.agent, "copilot");
  });
  it("bỏ qua agent hết hạn mức, đang standby hoặc đăng nhập hỏng", () => {
    const p = pickHead(status([row("copilot", false), row("antigravity", true, { standby: true }), row("claude", true, { loginState: "expired" }), row("codex", true)], ["copilot", "antigravity", "claude", "codex"]));
    assert.equal(p?.agent, "codex");
    assert.match(p!.why, /Copilot: đã dùng 85%/);
  });
  it("trong một agent, chọn đúng tài khoản còn dùng được", () => {
    const p = pickHead(status([row("claude", false, { accountId: "a" }), row("claude", true, { accountId: "b" })], ["claude"]));
    assert.deepEqual([p?.agent, p?.accountId], ["claude", "b"]);
  });
  it("thiếu headOrder thì theo order chung", () => {
    assert.equal(pickHead(status([row("copilot", true), row("claude", true)]))?.agent, "claude");
  });
  it("không còn ai dùng được thì trả null", () => {
    assert.equal(pickHead(status([row("copilot", false), row("claude", false)])), null);
  });
  it("headOptions nêu rõ cửa sổ 5 giờ và giờ hồi sớm nhất khi hết hạn mức", () => {
    const now = Date.UTC(2026, 11, 17, 15, 30, 0);
    const resetSec = Math.floor((now + 90 * 60_000) / 1000);
    const opts = headOptions(status([
      row("claude", false, { verdict: { ok: false, window: "fiveHour", resetsAt_sec: resetSec } }),
      row("claude", false, { accountId: "capped1", verdict: { ok: false, window: "fiveHour", resetsAt_sec: resetSec + 600 } }),
    ]), now);
    const claude = opts.find((o) => o.agent === "claude");
    assert.equal(claude?.pick, null);
    assert.match(claude?.reason ?? "", /^5 giờ hết - hồi \d{2}:\d{2}$/);
  });
});
