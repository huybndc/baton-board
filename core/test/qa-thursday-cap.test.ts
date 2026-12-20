import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { quotaFile } from "../src/accounts.ts";
import { ChatSession } from "../src/chat.ts";
import { agentStatus, autoPick, findLogin, loadPolicy, pickLogin } from "../src/policy.ts";
import { MAX_AGE_MS, writeReading } from "../src/quota.ts";
import { activeQuotaHit, recordQuotaHit } from "../src/quotaHits.ts";
import { recoveryAllowed } from "../src/recovery.ts";

const root = mkdtempSync(path.join(tmpdir(), "baton-capped1-week-"));
process.env.BATON_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const accounts = ["capped1", "capped-2"].map(id => {
  const home = path.join(root, id);
  mkdirSync(home);
  return { agent: "claude", id, home, quotaLimited: true };
});
writeFileSync(path.join(root, "baton-policy.json"), JSON.stringify({
  accounts, agents: { "claude:capped1": { threshold: 80 }, "claude:capped-2": { threshold: 80 } },
}));
const policy = loadPolicy();
const capped1 = findLogin(policy, "claude", "capped1")!;
const other = findLogin(policy, "claude", "capped-2")!;
const thu = (time: string) => new Date("2026-12-17T" + time + "+09:00");
const boundaries: [Date, boolean][] = [
  [thu("19:59:59"), false], [thu("20:00"), true], [thu("23:59:59.999"), true],
  [new Date("2026-12-18T00:00+09:00"), false], [new Date("2026-12-18T20:00+09:00"), false],
  [new Date("2026-12-24T11:00Z"), true],
];

function measure(now: Date, five: number | null, week: number, login = capped1, age = 0) {
  const window = (usedPercentage: number) => ({ usedPercentage, resetsAt_sec: now.getTime()/1000 + 600 });
  writeReading("claude", { fiveHour: five === null ? null : window(five), sevenDay: window(week) },
    now.getTime() - age, quotaFile(login));
  return agentStatus("claude", policy.rules, now, login);
}

for (const [now, late] of boundaries) {
  test("Capped A weekly admission and recovery at " + now.toISOString(), () => {
    for (const week of [79.9, 80, 83, 99.99, 100]) {
      const allowed = week < (late ? 100 : 80);
      const status = measure(now, 12, week);
      assert.equal(status.usedPercent, week);
      assert.equal(status.verdict.ok, allowed, "weekly " + week);
      assert.equal(pickLogin("claude", "capped1", policy, now, true, true).ok, allowed);
      assert.equal(pickLogin("claude", "capped1", policy, now).ok, allowed);
      assert.equal(autoPick("worker", { agents: ["claude"], account: "capped1", dialog: true, policy, now }).ok, allowed);
      assert.equal(recoveryAllowed(capped1, policy, now), allowed);
      if (!status.verdict.ok) {
        assert.equal(status.verdict.threshold, late ? 100 : 80);
        assert.equal(status.verdict.window, "sevenDay");
      }
    }
  });
}

test("five-hour, stale, missing and unrelated quotaLimited readings stay separate", () => {
  const now = thu("21:00");
  for (const age of [0, MAX_AGE_MS + 1]) {
    const v = measure(now, 80, 99, capped1, age).verdict;
    assert.deepEqual(!v.ok && [v.window, v.percent, v.threshold], ["fiveHour", 80, 80]);
    assert.equal(measure(now, 5, 100, capped1, age).verdict.ok, false);
    assert.equal(measure(now, null, 99, capped1, age).verdict.ok, true);
    assert.equal(pickLogin("claude", "capped1", policy, now, false, true).ok, false);
    assert.equal(recoveryAllowed(capped1, policy, now), false);
    assert.equal(measure(now, 5, 80, other, age).verdict.ok, false);
    assert.equal(recoveryAllowed(other, policy, now), false);
  }
});

test("external guard applies the same stop as the driver even when usedPercent is the weekly peak", () => {
  const rows = [measure(thu("20:00"), 82, 99), measure(thu("23:59"), 83, 99), measure(thu("21:00"), 10, 100),
    measure(thu("19:59"), 10, 83), measure(thu("21:00"), 10, 83, other)];
  const stops = execFileSync("python3", ["-c", `
import json, runpy, sys
guard = runpy.run_path("../queue/quota_guard.py")["interrupts"]
def stop(row):
    session = dict(kind="dialog", id="a", state="working", agent="claude", accountId=row["accountId"])
    return bool(list(guard([row], [session])))
print(json.dumps([stop(row) for row in json.loads(sys.argv[1])]))
`, JSON.stringify(rows)], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(stops), [false, true, true, true, true]);
});

test("Claude stream stops on the correct window, including partial events", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: thu("19:59") });
  const bin = path.join(root, "claude");
  writeFileSync(bin, `#!/usr/bin/env node
require("readline").createInterface({input: process.stdin}).on("line", line => {
  const rate_limit_info = JSON.parse(JSON.parse(line).message.content);
  console.log(JSON.stringify({type:"rate_limit_event", rate_limit_info}));
  console.log(JSON.stringify({type:"result", subtype:"success"}));
});`, { mode: 0o755 });
  let id = 0;
  async function turn(now: Date, five: number | null, week: number, login = capped1, status = "allowed") {
    t.mock.timers.setTime(now.getTime());
    const session = new ChatSession({ id: String(++id), login, cwd: root, bin });
    try {
      const done = new Promise<string>(resolve => session.subscribe(e => {
        if (e.t === "state" && e.state !== "working") resolve(e.state);
      }));
      session.send(JSON.stringify({ status, unifiedWindows: { five_hour: five === null ? null : { utilization: five/100 }, seven_day: { utilization: week/100 } } }));
      return await done;
    } finally { session.close(); }
  }
  for (const [now, late] of boundaries) assert.equal(await turn(now, 12, 83), late ? "idle" : "closed");
  assert.equal(await turn(thu("21:00"), null, 99.99), "idle");
  assert.equal(await turn(thu("21:00"), null, 99.9999999), "idle");
  assert.equal(await turn(thu("21:00"), null, 100), "closed");
  assert.equal(await turn(thu("21:00"), 83, 99), "closed");
  assert.equal(await turn(thu("21:00"), 12, 83, other), "closed");
  assert.equal(await turn(thu("21:00"), 12, 95, capped1, "rejected"), "closed");
  assert.ok(activeQuotaHit(capped1.key));
});

test("provider quota hit still blocks Capped A even by explicit name", () => {
  const now = new Date("2026-12-24T20:00+09:00");
  measure(now, 12, 95);
  recordQuotaHit(capped1.key, null, "test", now.getTime());
  for (const dialog of [true, false]) {
    const pick = pickLogin("claude", "capped1", policy, now, true, dialog);
    assert.equal(!pick.ok && pick.skips?.[0].code, "quota-hit");
  }
  assert.equal(recoveryAllowed(capped1, policy, now), false);
});
