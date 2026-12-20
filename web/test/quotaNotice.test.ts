import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Quota, Session } from "../src/fixtures/data.ts";
import {
  buildQuotaNotifications,
  formatQuotaBannerReset,
  formatQuotaReset,
  pickHandoffTarget,
  quotaNotificationWindowKey,
  quotaTabTitle,
} from "../src/lib/quotaNotice.ts";

describe("quotaNotice helpers", () => {
  it("formats reset time before and after reset", () => {
    const t = new Date(2026, 10, 28, 20, 40, 0).getTime();
    const future = Math.floor(new Date(2026, 10, 28, 20, 50, 0).getTime() / 1000);
    const past = Math.floor(new Date(2026, 10, 28, 20, 30, 0).getTime() / 1000);
    assert.equal(formatQuotaReset(future, t), "quota hồi 20:50");
    assert.equal(formatQuotaReset(past, t), "quota đã hồi");
    assert.equal(formatQuotaReset(null, t), "hết quota");
    assert.equal(formatQuotaBannerReset(future, t), "Quota hồi lúc 20:50.");
    assert.equal(formatQuotaBannerReset(past, t), "Quota đã hồi.");
  });

  it("formats tab title with quota count", () => {
    assert.equal(quotaTabTitle(0), "Baton");
    assert.equal(quotaTabTitle(2), "(2 hết quota) Baton");
  });

  it("picks an available agent and never the exhausted account", () => {
    const quotas: Quota[] = [
      { key: "claude:capped-2", agent: "claude", accountId: "capped-2", accountLabel: "Capped A", five: 68, week: 21, threshold: 65, standby: false, source: "measured", updatedAt: "20:49", expires: null },
      { key: "antigravity:capped1", agent: "antigravity", accountId: "capped1", accountLabel: "Capped A", five: 20, week: null, threshold: 100, standby: false, source: "manual", updatedAt: "20:49", expires: null },
      { key: "codex", agent: "codex", accountId: null, accountLabel: null, five: 0, week: 96, threshold: 80, standby: false, source: "measured", updatedAt: "20:49", expires: null },
    ];
    const target = pickHandoffTarget(quotas, "claude:capped-2");
    assert.equal(target.agent, "antigravity");
    assert.equal(target.account, "capped1");
  });

  it("builds deduplicated Windows notification payloads per account", () => {
    const now = new Date(2026, 10, 28, 20, 49, 0).getTime();
    const resets = Math.floor(new Date(2026, 10, 28, 20, 50, 0).getTime() / 1000);
    const quotas: Quota[] = [
      { key: "claude:capped-2", agent: "claude", accountId: "capped-2", accountLabel: "Capped A", five: 68, week: 21, threshold: 65, standby: false, source: "measured", updatedAt: "20:49", expires: null },
    ];
    const sessions: Session[] = [
      { uid: "1", agent: "claude", accountId: "capped-2", accountLabel: "Capped A", dir: "Prompting", status: "quota", since: "", summary: "Prompting · Triển khai MCP", lines: [], quotaResetsAt_sec: resets },
      { uid: "2", agent: "claude", accountId: "capped-2", accountLabel: "Capped A", dir: "beta_old", status: "quota", since: "", summary: "Beta · Vẽ 4 nhân vật", lines: [], quotaResetsAt_sec: resets },
    ];
    const notes = buildQuotaNotifications(sessions, quotas, now);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, "Claude - Capped A hết quota");
    assert.match(notes[0].body, /2 phiên dừng giữa chừng: Prompting, Beta\./);
    assert.match(notes[0].body, /Quota hồi lúc 20:50\./);
    assert.equal(notes[0].windowKey, quotaNotificationWindowKey("claude:capped-2", resets, now));
  });
});
