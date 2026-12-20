import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPolicy, writePatch } from "../src/policy.ts";

const fileWith = (codex: object, extra: object = {}): string => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "codex-pro-")), "baton-policy.json");
  writeFileSync(f, JSON.stringify({ agents: { codex, ...extra } }));
  return f;
};
const thresholdAt = (f: string, iso: string, key = "codex"): number => loadPolicy(f, new Date(iso)).rules[key].threshold;

test("codex pro: 100% holds until the end of 2027-01-04 in Korea", () => {
  const f = fileWith({ threshold: 100, proUntil: "2027-01-05" });
  assert.equal(thresholdAt(f, "2026-12-05T12:00:00Z"), 100);
  assert.equal(thresholdAt(f, "2027-01-04T14:59:59Z"), 100); // 23:59:59 KST
});

test("codex pro: from 2027-01-05 00:00 in Korea the 80% cap is back by itself", () => {
  const f = fileWith({ threshold: 100, proUntil: "2027-01-05" });
  assert.equal(thresholdAt(f, "2027-01-04T15:00:00Z"), 80); // 00:00 KST
  assert.equal(thresholdAt(f, "2027-02-01T00:00:00Z"), 80);
});

test("codex pro: a lower threshold stays; no date or a bad date keeps the cap", () => {
  assert.equal(thresholdAt(fileWith({ threshold: 60, proUntil: "2027-01-05" }), "2026-12-05T00:00:00Z"), 60);
  assert.equal(thresholdAt(fileWith({ threshold: 100 }), "2026-12-05T00:00:00Z"), 80);
  assert.equal(thresholdAt(fileWith({ threshold: 100, proUntil: "soon" }), "2026-12-05T00:00:00Z"), 80);
});

test("codex pro: writing a patch keeps the date and clamps by it", () => {
  const f = fileWith({ threshold: 80, proUntil: "2999-01-01" });
  writePatch({ codex: { threshold: 100 } }, f);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).agents.codex, { threshold: 100, proUntil: "2999-01-01" });
  const old = fileWith({ threshold: 80, proUntil: "2000-01-01" });
  writePatch({ codex: { threshold: 100 } }, old);
  assert.equal(JSON.parse(readFileSync(old, "utf8")).agents.codex.threshold, 80);
});
