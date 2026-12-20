import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-autoclose-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-autoclose-test-${process.pid}`;

const tmux = await import("../src/tmux.ts");
const { activeRows, archiveSession, closeStaleArchived, readMeta, writeMeta, unarchiveSession } = await import("../src/sessions.ts");
const { loadPolicy } = await import("../src/policy.ts");
const { createServer } = await import("../src/server.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const HOUR = 3600_000;
const spawn = (id: string) => assert.ok(tmux.spawnSession({ id, cwd: tmp, argv: ["sh", "-c", "echo xong; exec sleep 600"], env: {} }));

test("policy: autoCloseArchivedHours defaults to 12, null turns it off, bad values fall back", () => {
  const file = path.join(tmp, "p.json");
  writeFileSync(file, "{}");
  assert.equal(loadPolicy(file).autoCloseArchivedHours, 12);
  writeFileSync(file, JSON.stringify({ autoCloseArchivedHours: null }));
  assert.equal(loadPolicy(file).autoCloseArchivedHours, null);
  writeFileSync(file, JSON.stringify({ autoCloseArchivedHours: 3 }));
  assert.equal(loadPolicy(file).autoCloseArchivedHours, 3);
  writeFileSync(file, JSON.stringify({ autoCloseArchivedHours: 0 }));
  assert.equal(loadPolicy(file).autoCloseArchivedHours, 12);
});

test("closeStaleArchived closes only archived idle sessions past the limit", async () => {
  const archived = "aaaaaaaa-0000-4000-8000-000000000001";
  const live = "aaaaaaaa-0000-4000-8000-000000000002";
  spawn(archived);
  spawn(live);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(archiveSession(archived).ok);

  assert.deepEqual(closeStaleArchived(null, Date.now() + 100 * HOUR), [], "null disables");
  assert.deepEqual(closeStaleArchived(12, Date.now() + 1 * HOUR), [], "not idle long enough");
  assert.ok(tmux.hasSession(archived));

  assert.deepEqual(closeStaleArchived(12, Date.now() + 13 * HOUR), [archived]);
  assert.equal(tmux.hasSession(archived), false);
  assert.ok(tmux.hasSession(live), "a session on the board is never closed");
});

test("closeArchived closes every archived idle session at once and never one on the board", async () => {
  const archived = "aaaaaaaa-0000-4000-8000-000000000003";
  const board = "aaaaaaaa-0000-4000-8000-000000000004";
  spawn(archived);
  spawn(board);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(archiveSession(archived).ok);

  const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", async () => {
      try {
        const { port } = server.address() as { port: number };
        const r = await fetch(`http://127.0.0.1:${port}/api/sessions/archived/close`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        resolve({ status: r.status, body: await r.json() });
      } catch (e) {
        reject(e);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ids, [archived]);
  assert.equal(tmux.hasSession(archived), false);
  assert.ok(tmux.hasSession(board), "a session on the board is never closed");
});

test("only children are auto-archived, both while idle and after exit", () => {
  const now = Date.now();
  const idleSince_ms = now - 2 * HOUR;
  const cases = [
    { level: 1, archived: false },
    { level: 2, role: "head" as const, archived: false },
    { archived: false },
    { level: 2, archived: true },
    { level: 3, archived: true },
  ];
  const records = readMeta();
  const expected: Record<string, boolean> = {};
  for (const [i, { archived, ...hierarchy }] of cases.entries()) {
    for (const live of [true, false]) {
      const id = `aaaaaaaa-0000-4000-8000-0000000001${i}${Number(live)}`;
      const record = { agent: "shell", cwd: tmp, prompt: "", createdAt_ms: idleSince_ms, idleSince_ms, ...hierarchy };
      if (live) spawn(id);
      records[id] = live ? record : { ...record, ended: { cause: "agent-exited", at_ms: idleSince_ms, detectedAt_ms: now } };
      expected[id] = archived;
    }
  }
  writeMeta(records);
  tmux.clearCache();
  const rows = activeRows(now, { autoArchiveIdleMinutes: 90 });
  assert.deepEqual(Object.fromEntries(rows.filter(r => r.id in expected).map(r => [r.id, r.archived])), expected);
});

test("a restored session stays on the board until it has been idle that long again", async () => {
  const id = "aaaaaaaa-0000-4000-8000-000000000005";
  spawn(id);
  await new Promise((r) => setTimeout(r, 300));
  const limit = 90 * 60_000;
  writeMeta({ ...readMeta(), [id]: { agent: "shell", cwd: tmp, prompt: "", createdAt_ms: Date.now(), level: 2 } });
  const opts = { autoArchiveIdleMinutes: 60 };
  const row = (at: number) => activeRows(at, opts).find((r) => r.id === id)!;

  const first = Date.now() + HOUR;
  assert.equal(row(first).idleSeconds, 0, "first observation of a detached old session starts its idle clock");
  assert.equal(row(first + limit - 1).archived, false);
  const later = first + limit;
  assert.equal(row(later).archived, true, "idle past the limit is archived");
  assert.ok(unarchiveSession(id, later));
  assert.equal(row(later + 1000).archived, false, "restored: not archived again on the next refresh");
  assert.equal(row(later + limit - 1).archived, false);
  assert.equal(row(later + limit).archived, true, "a full idle period after the restore");
});

test("dọn thủ công giữ phiên đang chạy, phiên chờ duyệt, phiên chưa lưu trữ và đóng cả bản lưu đã thoát", async () => {
  const busy = "aaaaaaaa-0000-4000-8000-000000000008";
  const waiting = "aaaaaaaa-0000-4000-8000-000000000009";
  const ended = "aaaaaaaa-0000-4000-8000-000000000010";
  for (const [id, line] of [[busy, "esc to interrupt"], [waiting, "Do you want to proceed?"], [ended, "xong"]]) {
    assert.ok(tmux.spawnSession({ id, cwd: tmp, argv: ["sh", "-c", 'echo "$1"; exec sleep 600', "sh", line], env: {} }));
    assert.ok(archiveSession(id).ok);
  }
  await new Promise(r => setTimeout(r, 300));
  activeRows();
  tmux.killSession(ended);
  tmux.clearCache();
  const closed = closeStaleArchived(0);
  assert.ok(closed.includes(ended));
  for (const id of [busy, waiting]) {
    assert.ok(!closed.includes(id));
    assert.ok(tmux.hasSession(id));
  }
});
