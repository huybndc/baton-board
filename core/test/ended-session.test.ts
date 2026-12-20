import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-ended-")));
process.env.BATON_HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.BATON_TMUX_SOCKET = `baton-ended-test-${process.pid}`;

const tmux = await import("../src/tmux.ts");
const { createServer } = await import("../src/server.ts");
const { activeRows, closeSession, readMeta } = await import("../src/sessions.ts");

const savedPath = process.env.PATH ?? "";
const metaFile = path.join(tmp, "baton-core-sessions.json");
let base = "";
let server: ReturnType<typeof createServer>;

before(async () => {
  const bin = path.join(tmp, "bin");
  mkdirSync(bin);
  // A CLI that prints its result and quits mid-turn (no prompt back), like agy dying: the marker is
  // computed, so it can only come from what the CLI wrote, not from the prompt Baton passed it.
  writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh
for a; do m="$a"; done
(
  echo "dang lam $m"
  echo "KQ-$(printf %s "$m" | tr a-z A-Z)-XONG"
  exit 3
)
printf '%s' "$?" > "$BATON_HOME/$BATON_SESSION_ID.exit"
exec cat
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${savedPath}`;
  // keeps the private tmux server up between sessions
  execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "-f", "/dev/null", "new-session", "-d", "-s", "anchor", "sleep 600"]);
  server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => {
  server.close();
  process.env.PATH = savedPath;
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // no server left
  }
  rmSync(tmp, { recursive: true, force: true });
});

const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const addMeta = (extra: Record<string, unknown>) => writeFileSync(metaFile, JSON.stringify({ ...JSON.parse(readFileSync(metaFile, "utf8")), ...extra }));
const meta = (createdAt_ms: number, more: Record<string, unknown> = {}) => ({ agent: "antigravity", cwd: tmp, prompt: "", createdAt_ms, ...more });
const N = 17;
const marker = (i: number) => `KQ-JOB-${String(i).padStart(2, "0")}-XONG`;
const ids: string[] = [];

test(`${N} màn cuối qua script pane-died - danh sách và /screen giữ đúng ID`, async () => {
  for (let i = 0; i < N; i++) {
    const r = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, prompt: `job-${String(i).padStart(2, "0")}`, title: `việc ${i}` });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.agent, "claude", "an agent the caller names is kept");
    assert.equal(r.json.autoPick, undefined);
    ids.push(r.json.sessionId);
  }
  const saved = (id: string) => existsSync(path.join(tmux.endedDir(), `${id}.json`));
  // tmux 3.4 can leave a dead pane without dispatching pane-died. Keep its
  // shell alive and exercise the installed script with the child exit code.
  const deadline = performance.now() + 15_000;
  for (const [i, id] of ids.entries()) {
    const exitFile = path.join(tmp, `${id}.exit`);
    while (performance.now() < deadline && (!existsSync(exitFile) || !tmux.capture(id, { maxAgeMs: 0 })?.includes(marker(i)))) await sleep(20);
    const status = readFileSync(exitFile, "utf8");
    assert.equal(status, "3");
    const hook = execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "show-hooks", "-t", tmux.sessionName(id), "pane-died"], { encoding: "utf8" });
    assert.ok(hook.includes("pane-died.sh") && hook.includes(tmux.sessionName(id)));
    execFileSync("sh", [path.join(tmp, "pane-died.sh"), tmux.sessionName(id), status, "50"]);
  }
  assert.ok(ids.every(saved), "the pane-died script saved every session");
  for (let k = 0; k < 50 && ids.some((id) => tmux.hasSession(id)); k++) await sleep(100);
  assert.ok(ids.every((id) => !tmux.hasSession(id)), "tmux sessions are gone, as after an exit");
  tmux.clearCache();

  const list = await api("GET", "/api/sessions/active?detail=1");
  assert.equal(list.status, 200);
  for (const [i, id] of ids.entries()) {
    const row = list.json.sessions.find((r: any) => r.id === id);
    assert.ok(row, `session ${i} is still listed`);
    assert.deepEqual([row.live, row.archived, row.title, row.ended.cause, row.ended.exitStatus], [false, false, `việc ${i}`, "agent-exited", 3]);
    assert.equal(row.status, "idle");
    assert.equal(typeof row.ended.at_ms, "number");
    assert.ok(row.tail.join("\n").includes(marker(i)), `row ${i} tail shows the last output`);
  }
  const plain = await api("GET", "/api/sessions/active");
  assert.equal(plain.json.sessions.filter((r: any) => ids.includes(r.id) && r.ended?.cause === "agent-exited").length, N);

  for (const [i, id] of ids.entries()) {
    for (const q of ["", "?ansi=1", "?history=200"]) {
      const s = await api("GET", `/api/terminal/${id}/screen${q}`);
      assert.equal(s.status, 200);
      assert.equal(s.json.live, false);
      assert.equal(s.json.saved, true);
      assert.equal(s.json.ended.cause, "agent-exited");
      assert.ok(s.json.screen.includes(marker(i)), `screen ${i}${q} has the marker`);
      assert.ok(!s.json.screen.includes(marker((i + 1) % N)), "and only its own output");
    }
  }
  assert.equal((await api("GET", "/api/terminal/99999999-9999-4999-8999-999999999999/screen")).status, 404, "an unknown id is still 404");

  // closing an exited one keeps its record and last screen
  const del = await api("DELETE", `/api/sessions/${ids[0]}`);
  assert.equal(del.status, 200, JSON.stringify(del.json));
  const m0 = readMeta()[ids[0]];
  assert.deepEqual([m0.ended?.cause, m0.ended?.exitStatus], ["closed", 3]);
  const s0 = await api("GET", `/api/terminal/${ids[0]}/screen`);
  assert.ok(s0.json.screen.includes(marker(0)));
  assert.ok(!(await api("GET", "/api/sessions/active")).json.sessions.some((r: any) => r.id === ids[0]), "a closed session leaves the board");
});

test("bản ghi cũ không ai thấy chạy vào lưu trữ, không xoá; đóng phiên đang chạy giữ màn cuối; chạy lại thì hết 'ended'", async () => {
  const now = Date.now();
  const orphanNew = "22222222-2222-4222-8222-222222222222";
  const orphanOld = "44444444-4444-4444-8444-444444444444";
  const running = "55555555-5555-4555-8555-555555555555";
  const closing = "66666666-6666-4666-8666-666666666666";
  assert.ok(tmux.spawnSession({ id: running, cwd: tmp, argv: ["sleep", "30"], env: { MULMOTERMINAL_SESSION_AGENT: "claude" } }));
  assert.ok(tmux.spawnSession({ id: closing, cwd: tmp, argv: ["sh", "-c", "echo CLOSE-MARK-42; exec sleep 30"], env: { MULMOTERMINAL_SESSION_AGENT: "codex" } }));
  addMeta({
    [orphanNew]: meta(now - 60_000),
    [orphanOld]: meta(now - 40 * 24 * 3_600_000),
    [running]: meta(now - 60_000, { agent: "claude", ended: { at_ms: null, cause: "tmux-gone", detectedAt_ms: now - 60_000 } }),
    [closing]: meta(now - 60_000, { agent: "codex" }),
  });
  tmux.clearCache();
  const rows = activeRows(now);
  for (const id of [orphanNew, orphanOld]) {
    const r = rows.find((x) => x.id === id);
    assert.deepEqual([r?.live, r?.archived, r?.ended?.cause], [false, true, "tmux-gone"], "leftover goes to the archive, whatever its age");
    assert.ok(readMeta()[id], "and its record is kept");
  }
  const s = await api("GET", `/api/terminal/${orphanOld}/screen`);
  assert.deepEqual([s.status, s.json.screen, s.json.saved, s.json.live], [200, "", false, false]);
  const live = rows.find((r) => r.id === running);
  assert.deepEqual([live?.live, readMeta()[running].ended], [true, undefined], "running again is not ended");

  for (let k = 0; k < 30 && !(tmux.capture(closing) ?? "").includes("CLOSE-MARK-42"); k++) await sleep(100);
  assert.equal(closeSession(closing, "Huy", now), true);
  assert.equal(tmux.hasSession(closing), false);
  assert.deepEqual([readMeta()[closing].ended?.cause, readMeta()[closing].ended?.by], ["closed", "Huy"]);
  assert.ok((tmux.endedScreen(closing) ?? "").includes("CLOSE-MARK-42"), "close saves the last screen");
  assert.ok(!activeRows(now).some((r) => r.id === closing));
});

test("autoArchiveIdleMinutes (Huy đặt) đếm từ lúc agent dừng; không đặt thì phiên đã thoát ở lại bảng", () => {
  const id = ids[1];
  const record = readMeta()[id];
  addMeta({ [id]: { ...record, level: 2 } });
  const due = record.ended!.at_ms! + 90 * 60_000;
  assert.equal(activeRows(due).find(r => r.id === id)?.archived, false);
  const row = (at: number) => activeRows(at, { autoArchiveIdleMinutes: 30 }).find(r => r.id === id);
  assert.equal(row(due - 1)?.archived, false);
  assert.equal(row(due)?.archived, true);
  assert.ok(readMeta()[id], "archived, not deleted");
});
