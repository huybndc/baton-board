import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-interact-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-interact-test-${process.pid}`;

const { classifyScreen, stateOf } = await import("../src/screen.ts");
const { createServer } = await import("../src/server.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("screen: detects interactive /model menu without raising approval alarm", () => {
  const modelPicker = [
    "Select model",
    "❯ 1. Claude Sonnet (default)",
    "  2. Claude Opus",
    "  3. Claude Haiku",
    "Enter to confirm · Esc to cancel",
  ].join("\n");
  const st = classifyScreen(modelPicker);
  assert.equal(st.interactiveMenu, true);
  assert.equal(st.busy, false);

  const pickerNoApprovalWords = [
    "Select a model",
    "❯ Default (Sonnet)",
    "  Opus",
    "↑/↓ to navigate · Esc to go back",
  ].join("\n");
  const st2 = classifyScreen(pickerNoApprovalWords);
  assert.equal(st2.interactiveMenu, true);
  assert.equal(st2.attention, null);
  assert.equal(stateOf(st2), "idle");

  const done = classifyScreen("Đã hoàn thành.\n❯ ");
  assert.equal(done.interactiveMenu, false);
  assert.equal(done.attention, null);
});

test("slash commands, raw submit=false, SSE stream, archive and cleanup", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const api = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  const fakeBin = path.join(tmp, "bin");
  mkdirSync(fakeBin, { recursive: true });
  const keyLog = path.join(tmp, "raw-bytes.hex");
  writeFileSync(
    path.join(fakeBin, "agy"),
    `#!/bin/sh
for last; do :; done
if [ "$last" = "RAW_MODE" ]; then
  stty raw -echo
  exec ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");process.stdin.on("data",b=>fs.appendFileSync(${JSON.stringify(keyLog)},b.toString("hex")+"\\n"));'
fi
if [ "$last" = "BUSY_MODE" ]; then
  echo "⢿ Working on build..."
  echo "esc to cancel"
  exec cat
fi
echo "READY:$last"
exec cat
`,
    { mode: 0o755 },
  );

  const savedPath = process.env.PATH ?? "";
  process.env.PATH = `${fakeBin}:${savedPath}`;
  const created: string[] = [];

  try {
    // 1. Raw byte check: normal prompt uses bracketed paste, /command & submit=false send raw keystrokes
    const rawMade = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: "RAW_MODE" });
    assert.equal(rawMade.status, 200);
    const rawId = rawMade.json.sessionId as string;
    created.push(rawId);
    await new Promise((r) => setTimeout(r, 350));

    writeFileSync(keyLog, "");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { text: "hello" })).status, 200);
    await new Promise((r) => setTimeout(r, 150));
    const normalBytes = Buffer.from(readFileSync(keyLog, "utf8").replace(/\s+/g, ""), "hex").toString("utf8");
    assert.equal(normalBytes, "\x1b[200~hello\x1b[201~\r");

    writeFileSync(keyLog, "");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { text: "/compact" })).status, 200);
    await new Promise((r) => setTimeout(r, 150));
    const slashBytes = Buffer.from(readFileSync(keyLog, "utf8").replace(/\s+/g, ""), "hex").toString("utf8");
    assert.equal(slashBytes, "/compact\r");

    writeFileSync(keyLog, "");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { text: "/", submit: false })).status, 200);
    await new Promise((r) => setTimeout(r, 120));
    const partialBytes = Buffer.from(readFileSync(keyLog, "utf8").replace(/\s+/g, ""), "hex").toString("utf8");
    assert.equal(partialBytes, "/");

    writeFileSync(keyLog, "");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { key: "Ctrl+U" })).status, 200);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(readFileSync(keyLog, "utf8").replace(/\s+/g, ""), "15");

    // 2. SSE stream pushes initial screen and fast updates
    const chatMade = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: "SSE_TEST" });
    assert.equal(chatMade.status, 200);
    const chatId = chatMade.json.sessionId as string;
    created.push(chatId);
    await new Promise((r) => setTimeout(r, 300));

    const ac = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${port}/api/terminal/${chatId}/stream?ansi=1`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    const waitForMatch = async (re: RegExp, timeoutMs = 2500) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (re.test(sseBuf)) return;
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), Math.max(50, deadline - Date.now()))),
        ]);
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }
      assert.match(sseBuf, re);
    };
    await waitForMatch(/event: screen[\s\S]*SSE_TEST/);
    await api("POST", `/api/terminal/${chatId}/reply`, { text: "LIVE_SSE_LINE" });
    await waitForMatch(/LIVE_SSE_LINE/);
    ac.abort();

    // 3. Archive, unarchive, cleanup (never touches busy sessions)
    const busyMade = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: "BUSY_MODE" });
    assert.equal(busyMade.status, 200);
    const busyId = busyMade.json.sessionId as string;
    created.push(busyId);
    await new Promise((r) => setTimeout(r, 300));

    const arch = await api("POST", `/api/sessions/${chatId}/archive`);
    assert.equal(arch.status, 200);
    assert.equal(arch.json.archived, true);

    const activeDefault = await api("GET", "/api/sessions/active?detail=1");
    assert.equal(activeDefault.json.archivedCount, 1);
    assert.equal((activeDefault.json.sessions as { id: string }[]).some((s) => s.id === chatId), false);
    const tmuxDefault = await api("GET", "/api/tmux/sessions");
    assert.equal((tmuxDefault.json.sessions as { key: string }[]).some((s) => s.key === chatId), false);

    const archivedOnly = await api("GET", "/api/sessions/active?detail=1&archived=1");
    assert.deepEqual((archivedOnly.json.sessions as { id: string }[]).map((s) => s.id), [chatId]);

    // Unarchive restores it
    const unarch = await api("POST", `/api/sessions/${chatId}/unarchive`);
    assert.equal(unarch.status, 200);
    assert.equal(unarch.json.archived, false);
    const afterUnarch = await api("GET", "/api/sessions/active?detail=1");
    assert.equal(afterUnarch.json.archivedCount, 0);
    assert.equal((afterUnarch.json.sessions as { id: string }[]).some((s) => s.id === chatId), true);

    // Cleanup archives idle sessions (rawId, chatId) but leaves busyId untouched
    const clean = await api("POST", "/api/sessions/cleanup", { action: "archive" });
    assert.equal(clean.status, 200);
    assert.equal(clean.json.count, 2);
    const afterClean = await api("GET", "/api/sessions/active?detail=1");
    assert.deepEqual((afterClean.json.sessions as { id: string }[]).map((s) => s.id), [busyId]);
    assert.equal(afterClean.json.archivedCount, 2);

    // Auto-unarchive when archiving a busy session
    await api("POST", `/api/sessions/${busyId}/archive`);
    const autoUnarch = await api("GET", "/api/sessions/active?detail=1");
    assert.equal((autoUnarch.json.sessions as { id: string }[]).some((s) => s.id === busyId), true);

    // Policy autoArchiveIdleMinutes round-trip
    for (const minutes of [20, 30, 60, 90, 120]) {
      const pSet = await api("PUT", "/api/baton/policy", { autoArchiveIdleMinutes: minutes });
      assert.equal(pSet.status, 200);
      assert.equal(pSet.json.autoArchiveIdleMinutes, Math.max(minutes, 90));
    }
    const pClear = await api("PUT", "/api/baton/policy", { autoArchiveIdleMinutes: null });
    assert.equal(pClear.status, 200);
    assert.equal(pClear.json.autoArchiveIdleMinutes, null);
    assert.equal((await api("PUT", "/api/baton/policy", { autoArchiveIdleMinutes: 0 })).status, 400);

    // 4. Chronological sort & pinned drag-and-drop order (/api/sessions/order)
    await api("POST", `/api/sessions/${rawId}/unarchive`);
    await api("POST", `/api/sessions/${chatId}/unarchive`);
    // Touch rawId so its activityAt_ms is freshest, then pin chatId -> #1, busyId -> #2
    await api("POST", `/api/terminal/${rawId}/reply`, { text: "ping_order" });
    const pinRes = await api("PUT", "/api/sessions/order", { order: [chatId, busyId] });
    assert.equal(pinRes.status, 200);
    assert.deepEqual(pinRes.json.order, [chatId, busyId]);
    assert.equal((await api("PUT", "/api/sessions/order", { order: ["not-a-uuid"] })).status, 400);

    const ordered = await api("GET", "/api/sessions/active?detail=1");
    const rows = ordered.json.sessions as { id: string; pinIndex: number | null; activityAt_ms: number; createdAt_ms: number | null }[];
    assert.deepEqual(rows.slice(0, 2).map((r) => [r.id, r.pinIndex]), [[chatId, 0], [busyId, 1]]);
    assert.equal(rows[2].id, rawId);
    assert.equal(rows[2].pinIndex, null);
    assert.equal(typeof rows[2].activityAt_ms, "number");
    assert.equal(typeof rows[2].createdAt_ms, "number");

    const orderGet = await api("GET", "/api/sessions/order");
    assert.deepEqual(orderGet.json.order, [chatId, busyId]);

    // Archiving chatId automatically drops it from pinned order
    await api("POST", `/api/sessions/${chatId}/archive`);
    const orderAfterArch = await api("GET", "/api/sessions/order");
    assert.deepEqual(orderAfterArch.json.order, [busyId]);
  } finally {
    for (const cid of created) await api("DELETE", `/api/sessions/${cid}`);
    process.env.PATH = savedPath;
    server.close();
  }
});
