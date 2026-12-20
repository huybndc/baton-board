import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-quota-tracking-")));
process.env.HOME = tmp;
process.env.BATON_HOME = path.join(tmp, "baton");
process.env.BATON_LOGIN_CHECKS = "off";
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[name];

const { defaultLogin, quotaFile } = await import("../src/accounts.ts");
const { agentStatus, loadRules } = await import("../src/policy.ts");
const { codexLimitsFrom, MAX_AGE_MS, readCache, writeReading } = await import("../src/quota.ts");

const STATUSLINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "statusline.ts");

after(() => rmSync(tmp, { recursive: true, force: true }));

test("external Claude statusLine records 5h and 7d without clobbering Codex in shared cache", () => {
  const claudeDefault = defaultLogin("claude");
  const sharedFile = quotaFile(claudeDefault);
  const now = Date.now();
  writeReading("codex", { fiveHour: null, sevenDay: { usedPercentage: 91, resetsAt_sec: Math.floor(now / 1000) + 86400 } }, now, sharedFile);

  const payload = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 18, resets_at: Math.floor(now / 1000) + 7200 },
      seven_day: { used_percentage: 44, resets_at: Math.floor(now / 1000) + 259200 },
    },
  });
  const res = spawnSync(process.execPath, [STATUSLINE], {
    input: payload,
    encoding: "utf8",
    env: { ...process.env, HOME: tmp, BATON_HOME: path.join(tmp, "baton") },
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, "");
  assert.equal(res.stderr, "");

  const cache = readCache(sharedFile);
  assert.equal(cache.codex?.limits.sevenDay?.usedPercentage, 91);
  assert.equal(cache.claude?.limits.fiveHour?.usedPercentage, 18);
  assert.equal(cache.claude?.limits.sevenDay?.usedPercentage, 44);

  const st = agentStatus("claude", loadRules(), new Date(now + 1000), claudeDefault);
  assert.equal(st.fiveHour, 18);
  assert.equal(st.sevenDay, 44);
  assert.ok(typeof st.reportedAt_ms === "number");
});

test("external Claude statusLine with account cache path writes isolated per-account quota file", () => {
  const accLogin = {
    agent: "claude" as const,
    accountId: "capped-2",
    key: "claude:capped-2",
    label: "claude - Capped A",
    home: path.join(tmp, ".claude-limited"),
    quotaLimited: true,
  };
  const accFile = quotaFile(accLogin);
  const now = Date.now();
  const payload = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 12, resets_at: Math.floor(now / 1000) + 3600 },
      seven_day: { used_percentage: 51, resets_at: Math.floor(now / 1000) + 86400 },
    },
  });
  const res = spawnSync(process.execPath, [STATUSLINE, accFile], {
    input: payload,
    encoding: "utf8",
    env: { ...process.env, HOME: tmp, BATON_HOME: path.join(tmp, "baton") },
  });
  assert.equal(res.status, 0);
  const st = agentStatus("claude", loadRules(), new Date(now + 1000), accLogin);
  assert.equal(st.fiveHour, 12);
  assert.equal(st.sevenDay, 51);
  // Stale reading (> MAX_AGE_MS): current windows clear, lastReading keeps old numbers & timestamp
  const stale = agentStatus("claude", loadRules(), new Date(now + MAX_AGE_MS + 60_000), accLogin);
  assert.equal(stale.fiveHour, null);
  assert.equal(stale.sevenDay, null);
  assert.equal(stale.reportedAt_ms, null);
  assert.equal(stale.lastReading?.sevenDay?.usedPercentage, 51);
});

test("codexLimitsFrom handles prolite 7d-only payload (secondary null) and dual-window payloads", () => {
  const prolite = codexLimitsFrom({
    limitId: "codex",
    planType: "prolite",
    primary: { usedPercent: 91, windowDurationMins: 10080, resetsAt: 1797082289 },
    secondary: null,
  });
  assert.deepEqual(prolite, {
    fiveHour: null,
    sevenDay: { usedPercentage: 91, resetsAt_sec: 1797082289 },
  });

  const bothSwapped = codexLimitsFrom({
    primary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: 2000 },
    secondary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1000 },
  });
  assert.deepEqual(bothSwapped, {
    fiveHour: { usedPercentage: 25, resetsAt_sec: 1000 },
    sevenDay: { usedPercentage: 60, resetsAt_sec: 2000 },
  });
});
