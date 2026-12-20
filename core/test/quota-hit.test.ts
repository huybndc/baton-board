import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-quotahit-"));
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = `baton-quotahit-test-${process.pid}`;

const tmux = await import("../src/tmux.ts");
const { activeRows, writeMeta } = await import("../src/sessions.ts");
const { autoPick } = await import("../src/policy.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("a session screen that says out of quota keeps auto from picking that login until the reset", () => {
  const id = "71000000-0000-4000-8000-000000000001";
  assert.ok(tmux.spawnSession({ id, cwd: tmp, argv: ["sh", "-c", "echo 'Individual quota reached. Resets in 37h59m28s.'; exec sleep 600"], env: {} }));
  writeMeta({ [id]: { agent: "antigravity", cwd: tmp, prompt: "", createdAt_ms: Date.now() } });
  const now = Date.now();
  assert.equal(autoPick("review", { agents: ["antigravity"], now: new Date(now) }).ok, true);
  for (let i = 0; i < 20 && activeRows(now).find((r) => r.id === id)?.attention !== "quota"; i++) execFileSync("sleep", ["0.1"]);
  const p = autoPick("review", { agents: ["antigravity"], now: new Date(now) });
  assert.equal(p.ok, false);
  assert.equal(p.considered[0]?.code, "quota-hit");
  assert.equal(autoPick("review", { agents: ["antigravity"], now: new Date(now + 38 * 3600_000) }).ok, true);
});

test("a quota screen that stays put is recorded once: reading it again after the reset does not block again", () => {
  const id = "71000000-0000-4000-8000-000000000002";
  assert.ok(tmux.spawnSession({ id, cwd: tmp, argv: ["sh", "-c", "echo 'Individual quota reached. Resets in 1h.'; exec sleep 600"], env: {} }));
  writeMeta({ [id]: { agent: "copilot", cwd: tmp, prompt: "", createdAt_ms: Date.now() } });
  const t10 = Date.now();
  for (let i = 0; i < 20 && activeRows(t10).find((r) => r.id === id)?.attention !== "quota"; i++) execFileSync("sleep", ["0.1"]);
  assert.equal(autoPick("review", { agents: ["copilot"], now: new Date(t10 + 30 * 60_000) }).considered[0]?.code, "quota-hit");
  const t11 = t10 + 61 * 60_000;
  activeRows(t11);
  activeRows(t11 + 60_000);
  assert.notEqual(autoPick("review", { agents: ["copilot"], now: new Date(t11 + 2 * 60_000) }).considered.find((c) => c.agent === "copilot")?.code, "quota-hit");
});
