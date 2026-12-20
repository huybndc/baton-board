import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

// Everything lives in a temp folder, HOME included: no real quota cache is touched.
const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-quota-last-")));
process.env.HOME = tmp;
process.env.BATON_HOME = path.join(tmp, "baton");
process.env.BATON_LOGIN_CHECKS = "off";
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[name];

const { agentStatus, loadRules } = await import("../src/policy.ts");
const { defaultLogin, quotaFile } = await import("../src/accounts.ts");
const { readCache, writeReading } = await import("../src/quota.ts");
const { forgetAllChecks, rememberCheck } = await import("../src/identity.ts");

after(() => rmSync(tmp, { recursive: true, force: true }));

const login = defaultLogin("claude");
const file = quotaFile(login);
const now = Date.parse("2026-12-04T10:00:00Z");
const sec = (ms: number): number => Math.floor(ms / 1000);
const old = {
  fiveHour: { usedPercentage: 40, resetsAt_sec: sec(now - 60_000) },
  sevenDay: { usedPercentage: 62, resetsAt_sec: sec(now + 3_600_000) },
};

beforeEach(() => {
  rmSync(file, { force: true });
  forgetAllChecks();
});

test("a reading too old to show is still sent, window by window, as lastReading", () => {
  writeReading("claude", old, now - 3 * 3_600_000, file);
  const s = agentStatus("claude", loadRules(), new Date(now), login);
  assert.equal(s.fiveHour, null);
  assert.equal(s.sevenDay, null);
  assert.equal(s.reportedAt_ms, null);
  assert.deepEqual(s.lastReading, { reportedAt_ms: now - 3 * 3_600_000, ...old });
  // the verdict is what it was before: 62% of a 100% limit does not block
  assert.equal(s.verdict.ok, true);
});

test("no reading at all: lastReading is null, and an agent Baton does not measure has none", () => {
  assert.equal(agentStatus("claude", loadRules(), new Date(now), login).lastReading, null);
  assert.equal(agentStatus("copilot", loadRules(), new Date(now)).lastReading, null);
});

test("logging in as someone else drops the old reading, and only Claude's", () => {
  writeReading("claude", old, now, file);
  writeReading("codex", old, now, file);
  rememberCheck(login, { loggedIn: true, email: "first@example.test" });
  assert.ok(readCache(file).claude, "the first check only notes whose reading this is");
  rememberCheck(login, { loggedIn: false });
  assert.ok(readCache(file).claude, "logged out says nothing about whose quota it was");
  rememberCheck(login, { loggedIn: true, email: "First@example.test" });
  assert.ok(readCache(file).claude, "the same address in another case");
  rememberCheck(login, { loggedIn: true, email: "second@example.test" });
  assert.equal(readCache(file).claude, undefined);
  assert.ok(readCache(file).codex);
  writeReading("claude", old, now, file);
  rememberCheck(login, { loggedIn: true, email: "second@example.test" });
  assert.ok(readCache(file).claude, "the new owner's reading stays");
  assert.doesNotMatch(readFileSync(file, "utf8"), /example\.test/i);
});
