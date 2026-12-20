import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { printUsageLimits } from "../src/quota.ts";

const observed = new Date("2026-12-31T15:00:00Z");
const lines = [
  "Current session: 92% used \u00b7 resets Dec 31, 5:40pm (UTC)",
  "Current week (all models): 78% used \u00b7 resets Jan 3, 12am (UTC)",
];
const reply = (rows: string[]) => ({
  type: "result", local_command: "usage", num_turns: 0, is_error: false,
  result: rows.join("\n"),
});

test("native /usage reads the subscription windows in UTC across New Year", () => {
  const both = printUsageLimits(reply([...lines, "Current week (Sonnet): 5% used"]), observed);
  assert.deepEqual(both, {
    fiveHour: { usedPercentage: 92, resetsAt_sec: Date.parse("2026-12-31T17:40:00Z") / 1000 },
    sevenDay: { usedPercentage: 78, resetsAt_sec: Date.parse("2027-01-03T00:00:00Z") / 1000 },
  });
  assert.equal(printUsageLimits(reply([lines[1]]), observed)?.fiveHour, null);
});

test("old snapshots, model replies and unrecognised quota rows cannot refresh a reading", () => {
  const ok = reply(lines);
  for (const candidate of [
    { ...ok, local_command: "other" }, { ...ok, num_turns: 1 }, { ...ok, is_error: true },
    reply([...lines, "Usage as of yesterday"]), reply(["Estimated cost: $0.00"]),
    reply([lines[0].replace("92%", "192%")]), reply([lines[0].replace("Dec 31", "Dec 30")]),
  ]) assert.equal(printUsageLimits(candidate, observed), null);
});

test("headless exit writes the measured login only and never probes itself or interactive sessions", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "baton-print-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, "account.json");
  const initial = JSON.stringify({ codex: { reportedAt_ms: 42 } });
  writeFileSync(cache, initial);
  const tomorrow = new Date(Date.now() + 86400_000);
  const day = tomorrow.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const data = JSON.stringify(reply([`Current week (all models): 0% used \u00b7 resets ${day}, 12pm (UTC)`]));
  writeFileSync(path.join(dir, "claude"), `#!/bin/sh
test "$BATON_CLAUDE_USAGE_PROBE" = 1 && test "$1" = -p && test "$2" = /usage || exit 1
printf '%s' "$FIXTURE_USAGE"
`, { mode: 0o755 });
  const script = path.resolve(import.meta.dirname, "../bin/claude-print-quota.ts");
  function run(extra: NodeJS.ProcessEnv) {
    const res = spawnSync(process.execPath, [script, cache], {
      env: { ...process.env, PATH: dir, BATON_SESSION_ID: "", BATON_CLAUDE_USAGE_PROBE: "",
        CLAUDE_CODE_ENTRYPOINT: "sdk-cli", FIXTURE_USAGE: data, ...extra }, encoding: "utf8",
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout + res.stderr, "");
  }
  for (const extra of [{ CLAUDE_CODE_ENTRYPOINT: "cli" }, { BATON_CLAUDE_USAGE_PROBE: "1" },
    { BATON_SESSION_ID: "baton" }, { FIXTURE_USAGE: "invalid" }]) {
    run(extra);
    assert.equal(readFileSync(cache, "utf8"), initial);
  }
  run({});
  const saved = JSON.parse(readFileSync(cache, "utf8"));
  assert.equal(saved.codex.reportedAt_ms, 42);
  assert.equal(saved.claude.limits.sevenDay.usedPercentage, 0);
  assert.ok(saved.claude.reportedAt_ms > 0);
});
