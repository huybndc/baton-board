import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-bg-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-bg-test-${process.pid}`;

const { translateClaude, ChatSession } = await import("../src/chat.ts");
const tmux = await import("../src/tmux.ts");
const { activeRows, archiveSession, cleanupIdleSessions, closeStaleArchived, writeMeta } = await import("../src/sessions.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok(), "timed out");
};

test("translateClaude: background_tasks_changed gives the number still running", () => {
  const m = { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a", task_type: "local_bash" }] };
  assert.deepEqual(translateClaude(m), [{ t: "background", count: 1 }]);
  assert.deepEqual(translateClaude({ ...m, tasks: [] }), [{ t: "background", count: 0 }]);
});

test("chat: counts background tasks past the turn end and is working again when Claude wakes itself", async () => {
  const bin = path.join(tmp, "fake-claude.cjs");
  // Same order as a real capture: tasks_changed, result, ... tasks_changed [], init, (new turn), result.
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const out = (o) => console.log(JSON.stringify(o));
const init = () => out({ type: "system", subtype: "init", session_id: "S", model: "fake", permissionMode: "auto" });
const done = () => out({ type: "result", subtype: "success", is_error: false, result: "ok" });
const step = (name, fn) => { const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(tmp)} + "/" + name)) { clearInterval(t); fn(); } }, 10); };
require("node:readline").createInterface({ input: process.stdin }).once("line", () => {
  init();
  out({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a" }] });
  done();
  step("wake", () => { out({ type: "system", subtype: "background_tasks_changed", tasks: [] }); init(); });
  step("finish", done);
});
`,
  );
  chmodSync(bin, 0o755);
  const s = new ChatSession({ id: "bg1", cwd: tmp, bin });
  s.send("hi");
  await until(() => s.events.some((e) => e.t === "turn_end"));
  assert.deepEqual([s.state, s.background], ["idle", 1]);
  writeFileSync(path.join(tmp, "wake"), "");
  await until(() => s.state === "working");
  assert.equal(s.background, 0);
  writeFileSync(path.join(tmp, "finish"), "");
  await until(() => s.state === "idle");
  s.close();
  assert.equal(s.background, 0);
});

test("terminal: a session with a background shell is never auto-archived, tidied or closed in bulk", async () => {
  const id = "bbbbbbbb-0000-4000-8000-000000000001";
  assert.ok(tmux.spawnSession({ id, cwd: tmp, argv: ["sh", "-c", "echo '✻ Brewed for 3s · 1 shell, 1 monitor still running'; exec sleep 600"], env: {} }));
  await new Promise((r) => setTimeout(r, 300));
  const later = Date.now() + 20 * 3600_000;
  writeMeta({ [id]: { agent: "shell", cwd: tmp, prompt: "", createdAt_ms: Date.now(), idleSince_ms: Date.now(), level: 2 } });
  const row = activeRows(later, { autoArchiveIdleMinutes: 90 }).find((r) => r.id === id)!;
  assert.deepEqual([row.activity?.kind, row.archived], ["background", false]);
  assert.deepEqual(cleanupIdleSessions({ action: "close", now_ms: later }).ids, []);
  assert.deepEqual(cleanupIdleSessions({ action: "archive", now_ms: later }).ids, []);
  assert.ok(archiveSession(id).ok, "archiving by hand is still allowed");
  assert.deepEqual(closeStaleArchived(0, later), []);
  assert.ok(tmux.hasSession(id));
});
