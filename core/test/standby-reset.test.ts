import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "baton-standby-"));
process.env.HOME = root;
const { quotaFile } = await import("../src/accounts.ts");
const { policyFile, rateLimitFile } = await import("../src/paths.ts");
const { agentStatus, loadPolicy, writePatch } = await import("../src/policy.ts");
const { writeReading } = await import("../src/quota.ts");

beforeEach(() => { process.env.BATON_HOME = mkdtempSync(join(root, "state-")); });
after(() => rmSync(root, { recursive: true, force: true }));

const reset = Math.floor(Date.now() / 1000) + 7200;
const next = reset + 7 * 86400;
const at = (sec: number) => new Date(sec * 1000);
const saved = () => JSON.parse(readFileSync(policyFile(), "utf8"));
const measure = (agent: "claude" | "codex", sec: number, file = rateLimitFile()) =>
  writeReading(agent, { fiveHour: null, sevenDay: { usedPercentage: 32, resetsAt_sec: sec } }, Date.now(), file);

test("Standby persists up to the weekly boundary, releases exactly then even without cache", () => {
  measure("claude", reset);
  writePatch({ claude: { standby: true, threshold: 60 } });
  assert.equal(saved().agents.claude.standbyResetAt_sec, reset);
  const inode = statSync(policyFile()).ino;
  rmSync(rateLimitFile());
  const before = loadPolicy(policyFile(), new Date(reset * 1000 - 1));
  assert.equal(before.rules.claude.standby, true);
  assert.equal(statSync(policyFile()).ino, inode);
  assert.equal(loadPolicy(policyFile(), at(reset)).rules.claude.standby, false);
  assert.deepEqual(saved().agents.claude, { standby: false, threshold: 60 });
  assert.equal(loadPolicy().rules.claude.standby, false);
});

test("a later measured reset releases immediately, re-enabling uses the new week", () => {
  measure("codex", reset);
  writePatch({ codex: { standby: true } });
  assert.equal(loadPolicy().rules.codex.standby, true);
  measure("codex", reset - 60);
  assert.equal(loadPolicy().rules.codex.standby, true);
  assert.equal(saved().agents.codex.standbyResetAt_sec, reset);
  measure("codex", next);
  const policy = loadPolicy();
  assert.equal(agentStatus("codex", policy.rules).verdict.ok, true);
  assert.deepEqual(saved().agents.codex, { standby: false });
  writePatch({ codex: { standby: true } });
  assert.equal(saved().agents.codex.standbyResetAt_sec, next);
  assert.equal(loadPolicy(policyFile(), at(reset + 1)).rules.codex.standby, true);
  writePatch({ codex: { standby: false } });
  assert.deepEqual(saved().agents.codex, { standby: false });
});

test("legacy Standby binds each login's last measured week even after the reading ages out", () => {
  const key = "claude:capped1";
  writeFileSync(policyFile(), JSON.stringify({
    accounts: [{ agent: "claude", id: "capped1", home: join(root, "capped1") }],
    agents: { claude: { standby: true }, [key]: { standby: true, custom: 1 } }, custom: true,
  }));
  const capped1 = loadPolicy().logins.claude.find(l => l.key === key)!;
  measure("claude", next);
  measure("claude", reset, quotaFile(capped1));
  const before = loadPolicy(policyFile(), at(reset - 1));
  assert.equal(before.rules[key].standby, true);
  assert.equal(saved().agents[key].standbyResetAt_sec, reset);
  assert.equal(saved().agents.claude.standbyResetAt_sec, next);
  const after = loadPolicy(policyFile(), at(reset + 1));
  assert.equal(after.rules.claude.standby, true);
  assert.equal(after.rules[key].standby, false);
  assert.deepEqual(saved().agents[key], { standby: false, custom: 1 });
  assert.equal(saved().custom, true);
});

test("legacy Standby first seen after reset releases once, stale cache cannot undo a new opt-in", () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  measure("claude", past);
  writeFileSync(policyFile(), JSON.stringify({ agents: { claude: { standby: true } } }));
  assert.equal(loadPolicy().rules.claude.standby, false);
  writePatch({ claude: { standby: true } });
  assert.equal(loadPolicy().rules.claude.standby, true);
  measure("claude", reset);
  assert.equal(loadPolicy().rules.claude.standby, true);
  assert.equal(saved().agents.claude.standbyResetAt_sec, reset);
  assert.equal(loadPolicy(policyFile(), at(reset)).rules.claude.standby, false);
});

test("manual usage, five-hour resets, missing or invalid weekly readings never release Standby", () => {
  writeReading("claude", { fiveHour: { usedPercentage: 50, resetsAt_sec: reset }, sevenDay: null });
  measure("codex", 0);
  const entries = { claude: { standby: true }, codex: { standby: true }, antigravity: { standby: true, manualPercent: 10 }, copilot: { standby: true } };
  writePatch(entries);
  const p = loadPolicy(policyFile(), at(next));
  for (const key of Object.keys(entries)) {
    assert.equal(p.rules[key].standby, true);
    assert.equal(saved().agents[key].standbyResetAt_sec, undefined);
  }
});

test("if the automatic save fails, keep Standby and report the error until the next check", () => {
  measure("claude", reset);
  writePatch({ claude: { standby: true } });
  const blocked = policyFile() + "." + process.pid + ".tmp";
  mkdirSync(blocked);
  const policy = loadPolicy(policyFile(), at(reset));
  assert.equal(policy.rules.claude.standby, true);
  assert.equal(policy.errors.length, 1);
  assert.equal(saved().agents.claude.standby, true);
  rmSync(blocked, { recursive: true });
  assert.equal(loadPolicy(policyFile(), at(reset)).rules.claude.standby, false);
});
