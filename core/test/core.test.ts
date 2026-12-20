import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-core-"));
const claudeDir = path.join(tmp, "claude-config");
process.env.BATON_HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = claudeDir;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-core-test-${process.pid}`;

const { classifyScreen, stateOf } = await import("../src/screen.ts");
const { agyLimitsFrom, claudeLimitsFrom, codexLimitsFrom, usedPercent, writeReading } = await import("../src/quota.ts");
const { loadRules, verdict, writePatch, agentStatus } = await import("../src/policy.ts");
const { parseTurns } = await import("../src/transcript.ts");
const { agentArgv, resolveBin } = await import("../src/agents.ts");
const { claudeProjectDir } = await import("../src/paths.ts");
const { writeAllowed, hostAllowed, createServer } = await import("../src/server.ts");
const { createWorktree, startSession } = await import("../src/sessions.ts");
const tmuxMod = await import("../src/tmux.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const FOOTER = ["─".repeat(30), "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)", "? for shortcuts"].join("\n");

test("screen: approval, error, busy, done", () => {
  assert.equal(classifyScreen("● Bash(rm x)\nDo you want to proceed?\n❯ 1. Yes\n  2. No").attention, "approval");
  const err = classifyScreen(`● Ran npm test\n  Error: Cannot find module 'x'\n${FOOTER}`);
  assert.equal(err.attention, "error");
  assert.deepEqual(err.tail, ["● Ran npm test", "Error: Cannot find module 'x'"]);
  assert.equal(stateOf(classifyScreen("⢿ Editing files...\n" + "─".repeat(9) + "\nesc to cancel   auto · Gemini 4 Neon · high")), "working");
  assert.equal(classifyScreen("Tôi đang chạy kiểm thử.\n● [03:11:26] node /tmp/live-audit.mjs running\n" + "─".repeat(9) + "\n> ").busy, true);
  assert.equal(classifyScreen("* Considering… (21s · ↓ 2.1k tokens · still thinking)\n❯ ").busy, true);
  const tdd = classifyScreen("Error: Cannot find module './studio-link'\n● Cả hai bài kiểm tra đều fail đúng như lỗi\n* Considering… (4m 0s · ↓ 21.1k tokens)");
  assert.deepEqual([tdd.busy, tdd.attention], [true, null]);
  const done = classifyScreen(`Đã xong: 91 test đạt.\n✻ Cooked for 8m · done\n${FOOTER}`);
  assert.equal(stateOf(done), "idle");
  assert.equal(done.attention, null);
  assert.equal(classifyScreen("\x1b[31mError: red\x1b[0m").attention, "error");
});

test("quota: claude statusline and codex rpc parsing, staleness", () => {
  assert.equal(claudeLimitsFrom({ model: {} }), null);
  const c = claudeLimitsFrom({ rate_limits: { five_hour: { used_percentage: 42, resets_at: 1 }, seven_day: { used_percentage: 10 } } });
  assert.deepEqual(c, { fiveHour: { usedPercentage: 42, resetsAt_sec: 1 }, sevenDay: { usedPercentage: 10, resetsAt_sec: null } });
  const x = codexLimitsFrom({ primary: { usedPercent: 95, windowDurationMins: 10080 }, secondary: { usedPercent: 21, windowDurationMins: 300 } });
  assert.equal(x?.fiveHour?.usedPercentage, 21);
  assert.equal(x?.sevenDay?.usedPercentage, 95);
  const a = agyLimitsFrom({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.99, reset_time: "2026-12-27T03:19:55Z" },
              { id: "gemini-5h", window: "5h", remaining_fraction: 0.97, reset_time: "2026-12-20T12:58:46Z" },
            ],
          },
        ],
      },
    },
  });
  assert.equal(a?.fiveHour?.usedPercentage, 3);
  assert.equal(a?.sevenDay?.usedPercentage, 1);
  assert.equal(a?.sevenDay?.resetsAt_sec, Math.floor(Date.parse("2026-12-27T03:19:55Z") / 1000));
  assert.equal(agyLimitsFrom({ status: "ERROR" }), null);
  writeReading("claude", c!, 1_000_000);
  assert.equal(usedPercent("claude", 1_000_000 + 60_000), 42);
  assert.equal(usedPercent("claude", 1_000_000 + 2 * 60 * 60_000), null);
});

test("policy: codex capped and never blind, standby, broken file never widens", () => {
  writePatch({ codex: { threshold: 99 }, copilot: { standby: true } });
  const r = loadRules();
  assert.equal(r.codex.threshold, 80);
  assert.equal(verdict(r.codex, "codex", null, "2026-11-27").ok, false);
  assert.equal(verdict(r.copilot, "copilot", 1, "2026-11-27").ok, false);
  assert.equal(verdict(r.claude, "claude", 50, "2026-11-27").ok, true);
  assert.equal(verdict(r.copilot, "copilot", 1, "2026-12-21").ok, false);
  writeFileSync(path.join(tmp, "baton-policy.json"), "{broken");
  assert.equal(loadRules().codex.threshold, 80);
  assert.throws(() => writePatch({ claude: { standby: true } }));
  assert.equal(readFileSync(path.join(tmp, "baton-policy.json"), "utf8"), "{broken");
  writeFileSync(path.join(tmp, "baton-policy.json"), "{}");
  assert.equal(agentStatus("antigravity").source, "none");
});

test("transcript: turns, tool calls, skips tool results and commands", () => {
  const lines = [
    { type: "user", message: { content: "<command-name>/clear</command-name>" } },
    { type: "user", timestamp: "t1", message: { content: "Sửa lỗi build" } },
    { type: "assistant", message: { content: [{ type: "text", text: "Đọc file." }, { type: "tool_use", name: "Bash", input: { command: "npm run build\nmore" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: "Xong." }] } },
  ].map((o) => JSON.stringify(o));
  const turns = parseTurns(lines);
  assert.equal(turns.length, 1);
  assert.deepEqual(
    turns[0].rows.map((r) => [r.kind, r.text]),
    [
      ["user", "Sửa lỗi build"],
      ["assistant", "Đọc file."],
      ["tool", "Bash npm run build"],
      ["assistant", "Xong."],
    ],
  );
});

test("agents: bare argv, prompt on argv, no hooks or system prompt", () => {
  const argv = agentArgv("claude", "11111111-1111-4111-8111-111111111111", "do it");
  assert.equal(argv.at(-1), "do it");
  assert.ok(!argv.includes("--append-system-prompt"));
  assert.ok(argv.join(" ").includes("statusLine"));
  assert.deepEqual(agentArgv("antigravity", "x", "go"), ["agy", "--model", "gemini-4-neon-medium", "--dangerously-skip-permissions", "--prompt-interactive", "go"]);
  assert.deepEqual(agentArgv("antigravity", "x", " "), ["agy", "--model", "gemini-4-neon-medium", "--dangerously-skip-permissions"]);
});

test("origin guard", () => {
  assert.equal(writeAllowed("GET", "https://evil.com", "127.0.0.1:6856", undefined), true);
  assert.equal(writeAllowed("POST", "https://evil.com", "127.0.0.1:6856", undefined), false);
  assert.equal(writeAllowed("POST", "http://127.0.0.1:6856", "127.0.0.1:6856", "same-origin"), true);
  assert.equal(writeAllowed("POST", undefined, "127.0.0.1:34567", undefined), true);
  assert.equal(writeAllowed("DELETE", undefined, "x", "cross-site"), false);
  assert.equal(writeAllowed("POST", "file://", undefined, undefined), false);
  assert.equal(writeAllowed("POST", "data:text/html,x", "", undefined), false);
  assert.equal(writeAllowed("POST", "null", "127.0.0.1:6856", undefined), false);
  assert.equal(writeAllowed("POST", "http://127.0.0.1:6856", "127.0.0.1:6856", "cross-site"), false);
  assert.equal(writeAllowed("POST", "ftp://127.0.0.1:6856", "127.0.0.1:6856", undefined), false);
});

test("host guard: only loopback names or BATON_ALLOWED_HOSTS reach /api (DNS rebinding)", async () => {
  for (const h of ["localhost", "localhost:6856", "127.0.0.1:34567", "[::1]:6856", "[::1]", "LOCALHOST:1"]) assert.equal(hostAllowed(h, ""), true, h);
  for (const h of [undefined, "", "evil.example:6856", "127.0.0.1.evil.example", "localhost.evil.example:6856", "[::2]:6856", "evil.ts.net:8443"]) assert.equal(hostAllowed(h, ""), false, String(h));
  assert.equal(hostAllowed("box.tail.ts.net:8443", " box.tail.ts.net , other.example "), true);
  assert.equal(hostAllowed("Other.Example", "box.tail.ts.net,other.example"), true);
  assert.equal(hostAllowed("evil.example", "box.tail.ts.net"), false);

  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = (method: string, p: string, host: string, origin?: string) =>
    new Promise<number>((resolve, reject) => {
      const headers: Record<string, string> = { host };
      if (origin) headers.origin = origin;
      const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  try {
    assert.equal(await call("POST", "/api/khong-ton-tai", "evil.example:6856", "http://evil.example:6856"), 403);
    assert.equal(await call("GET", "/api/khong-ton-tai", "evil.example:6856"), 403);
    assert.equal(await call("GET", "/api/khong-ton-tai", `127.0.0.1:${port}`), 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("resolveBin skips directories and empty PATH segments", () => {
  const dir = mkdtempSync(path.join(tmp, "path-check-"));
  mkdirSync(path.join(dir, "fake-cli"));
  assert.equal(resolveBin("fake-cli", `:${dir}`), null);
  const exe = path.join(dir, "real-cli");
  writeFileSync(exe, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(resolveBin("real-cli", `:${dir}`), exe);
});

test("worktree forks from the caller's HEAD and does not leak when binary missing", () => {
  const repo = mkdtempSync(path.join(tmp, "core-repo-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" }).toString().trim();
  g("init", "-q", "-b", "master");
  g("commit", "-q", "--allow-empty", "-m", "base");
  g("switch", "-q", "-c", "feat/wip");
  g("commit", "-q", "--allow-empty", "-m", "wip");
  const wt = createWorktree(repo, "Giữ bản nháp", "HEAD");
  assert.ok(wt);
  assert.equal(wt.branch, "agent/giu-ban-nhap");
  assert.match(execFileSync("git", ["-C", wt.path, "log", "--oneline", "-1"]).toString(), /wip/);
  assert.equal(createWorktree(repo, "x", "--upload-pack=evil"), null);
  // Check startSession with a repo when a fake binary is missing doesn't create a worktree
  const wtRoot = `${repo}.worktrees`;
  const beforeEntries = existsSync(wtRoot) ? execFileSync("ls", [wtRoot], { encoding: "utf8" }) : "";
  const bad = startSession({ agent: "antigravity", cwd: repo, prompt: "", run: false, worktree: { task: "bad-base", base: "nonexistent-ref" } });
  assert.equal(bad.ok, false);
  assert.equal(existsSync(wtRoot) ? execFileSync("ls", [wtRoot], { encoding: "utf8" }) : "", beforeEntries);
});

test("server end to end on a private tmux socket", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  const savedPath = process.env.PATH ?? "";
  const createdIds: string[] = [];
  try {
    // Health, unplaced, grid-layout, origin guard, input validation
    assert.equal((await api("GET", "/api/health")).json.socket, process.env.BATON_TMUX_SOCKET);
    assert.deepEqual((await api("GET", "/api/sessions/unplaced")).json, { sessions: [] });
    assert.deepEqual((await api("GET", "/api/grid-layout")).json, { layout: { cells: [] } });
    assert.equal((await api("POST", "/api/sessions", { openedBy: { agent: "test" }, agent: "claude" }, { origin: "https://evil.com" })).status, 403);
    assert.equal((await api("GET", "/api/terminal/%E0%A4%A/screen")).status, 400);
    assert.equal((await api("POST", "/api/sessions", [1, 2, 3])).status, 400);
    assert.equal((await api("POST", "/api/sessions", { openedBy: { agent: "test" }, agent: "antigravity", cwd: 123 })).status, 400);
    assert.equal((await api("POST", "/api/sessions", "a".repeat(1024 * 1024 + 10))).status, 413);

    const fake = path.join(tmp, "bin");
    mkdirSync(fake, { recursive: true });
    const keyLog = path.join(tmp, "keys.hex");
    writeFileSync(
      path.join(fake, "agy"),
      `#!/bin/sh
echo "READY:$*"
for last; do :; done
if [ "$last" = "RAW_KEYS" ]; then
  stty raw -echo
  exec ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");process.stdin.on("data",b=>fs.appendFileSync(${JSON.stringify(keyLog)},b.toString("hex")+"\\n"));'
fi
exec cat
`,
      { mode: 0o755 },
    );
    writeFileSync(path.join(fake, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    process.env.PATH = `${fake}:${savedPath}`;

    // Rate-limits endpoint (with fake codex exiting immediately, must not crash)
    const rl = await api("GET", "/api/rate-limits");
    assert.equal(rl.status, 200);
    assert.equal("claude" in rl.json && "codex" in rl.json, true);

    // Open session, reply text, screen options, active, activity, session meta
    const made = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: "hi" });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const id = made.json.sessionId as string;
    createdIds.push(id);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await api("POST", `/api/terminal/${id}/reply`, { text: "\x01\x02" })).status, 400);
    assert.equal((await api("POST", `/api/terminal/${id}/reply`, { text: "xin chao" })).status, 200);
    await new Promise((r) => setTimeout(r, 400));
    const screen = (await api("GET", `/api/terminal/${id}/screen`)).json.screen as string;
    assert.match(screen, /xin chao/);
    assert.equal((await api("GET", `/api/terminal/${id}/screen?history=-10`)).status, 200);
    assert.equal((await api("GET", `/api/terminal/${id}/screen?history=10.5&ansi=1`)).status, 200);
    assert.equal((await api("GET", `/api/session/${id}`)).json.lastPrompt, "hi");
    const active = (await api("GET", "/api/sessions/active?detail=1")).json.sessions as { id: string; agent: string; live: boolean }[];
    assert.deepEqual(
      active.map((s) => [s.id, s.agent, s.live]),
      [[id, "antigravity", true]],
    );
    const activeLite = (await api("GET", "/api/sessions/active")).json.sessions as Record<string, unknown>[];
    assert.equal("live" in activeLite[0], false);
    const act = (await api("GET", `/api/activity?ids=${id},${id}`)).json as Record<string, { working: boolean; waiting: boolean }>;
    assert.equal(typeof act[id]?.working, "boolean");

    // Key reply exact byte verification (single + multi keys)
    const rawMade = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: "RAW_KEYS" });
    assert.equal(rawMade.status, 200);
    const rawId = rawMade.json.sessionId as string;
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(keyLog, "");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { keys: ["Down", "Enter"] })).status, 200);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(readFileSync(keyLog, "utf8").trim().replace(/\n/g, ""), "1b5b420d");
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { key: "NotAKey" })).status, 400);
    assert.equal((await api("POST", `/api/terminal/${rawId}/reply`, { keys: [] })).status, 400);
    assert.equal((await api("DELETE", `/api/sessions/${rawId}`)).json.closed, true);

    // Worktree via POST /api/sessions
    const repo = mkdtempSync(path.join(tmp, "api-wt-"));
    const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" }).toString().trim();
    g("init", "-q", "-b", "main");
    g("commit", "-q", "--allow-empty", "-m", "root");
    const wtMade = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: repo, prompt: "wt", worktree: { task: "Sua loi", base: "HEAD" } });
    assert.equal(wtMade.status, 200, JSON.stringify(wtMade.json));
    assert.equal((wtMade.json.worktree as { branch: string }).branch, "agent/sua-loi");
    assert.equal((await api("DELETE", `/api/sessions/${wtMade.json.sessionId as string}`)).json.closed, true);

    // Transcript endpoint: pagination, trailing slash cwd, non-claude, invalid id
    const trId = "33333333-3333-4333-8333-333333333333";
    const trDir = claudeProjectDir(tmp);
    mkdirSync(trDir, { recursive: true });
    const turns35 = Array.from({ length: 35 }, (_, i) => [
      JSON.stringify({ type: "user", timestamp: `t${i}`, message: { content: `msg ${i}` } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `ans ${i}` }] } }),
    ]).flat();
    writeFileSync(path.join(trDir, `${trId}.jsonl`), turns35.join("\n") + "\n");
    const tr1 = await api("GET", `/api/transcript/view?session=${trId}&cwd=${encodeURIComponent(`${tmp}/`)}`);
    assert.equal((tr1.json.view as { status: string }).status, "ok");
    assert.equal((tr1.json.view as { turns: unknown[] }).turns.length, 30);
    assert.equal(tr1.json.older, "5");
    const tr2 = await api("GET", `/api/transcript/view?session=${trId}&cwd=${encodeURIComponent(tmp)}&older=5`);
    assert.equal((tr2.json.view as { turns: unknown[] }).turns.length, 5);
    assert.equal(tr2.json.older, null);
    assert.equal(((await api("GET", `/api/transcript/view?session=${id}`)).json.view as { status: string }).status, "not-supported");
    assert.equal(((await api("GET", "/api/transcript/view?session=bad-id")).json.view as { status: string }).status, "none");

    // Policy & usage endpoints
    assert.equal((await api("PUT", "/api/baton/policy", { agent: "claude", standby: true, threshold: 999 })).status, 400);
    assert.equal((await api("PUT", "/api/baton/policy", { agent: "codex", threshold: 95 })).status, 200);
    const savedPol = JSON.parse(readFileSync(path.join(tmp, "baton-policy.json"), "utf8")) as { agents: { codex: { threshold: number } } };
    assert.equal(savedPol.agents.codex.threshold, 80);
    const usage = await api("PUT", "/api/baton/usage", { agent: "antigravity", percent: 45 });
    assert.equal(usage.status, 200);
    assert.equal(usage.json.usedPercent, 45);
    assert.equal(usage.json.source, "manual");
    const allSt = await api("PUT", "/api/baton/policy", { allStandby: true });
    assert.equal(allSt.status, 200);
    assert.equal((allSt.json.agents as { standby: boolean }[]).every((a) => a.standby), true);
    await api("PUT", "/api/baton/policy", { allStandby: false });
    const st = (await api("GET", "/api/baton/status")).json;
    assert.equal((st.agents as unknown[]).length, 4);

    // SPEC append
    const specDir = mkdtempSync(path.join(tmp, "spec-"));
    writeFileSync(path.join(specDir, "SPEC.md"), "");
    assert.equal((await api("POST", "/api/cockpit/spec/append", { cwd: specDir, text: "First note" })).status, 200);
    assert.equal(readFileSync(path.join(specDir, "SPEC.md"), "utf8"), "First note\n");
    assert.equal((await api("POST", "/api/cockpit/spec/append", { cwd: specDir, text: "Second note" })).status, 200);
    assert.equal(readFileSync(path.join(specDir, "SPEC.md"), "utf8"), "First note\n\nSecond note\n");

    // Close session & verify immediate cache invalidation
    assert.equal((await api("POST", `/api/terminal/${id}/reply`, { key: "Ctrl+C" })).status, 200);
    assert.equal((await api("DELETE", `/api/sessions/${id}`)).json.closed, true);
    // the record stays: the link says it was closed, and by whom, instead of "no such session"
    const after = await api("GET", `/api/terminal/${id}/screen`);
    assert.equal(after.status, 200);
    const ended = after.json.ended as { cause: string; by: string };
    assert.deepEqual([after.json.live, ended.cause, ended.by], [false, "closed", "api"]);
    const listed = (await api("GET", "/api/sessions/active?includeArchived=1")).json.sessions as { id: string }[];
    assert.ok(!listed.some((s) => s.id === id));
    assert.equal((await api("GET", `/api/terminal/00000000-0000-4000-8000-000000000000/screen`)).status, 404);
  } finally {
    for (const cid of createdIds) await api("DELETE", `/api/sessions/${cid}`);
    process.env.PATH = savedPath;
    server.close();
  }
});

test("dashboard refresh batches and caches tmux calls (before: 22 for 4 sessions -> after: 2)", async () => {
  const wrapDir = mkdtempSync(path.join(tmp, "tmux-wrap-"));
  const callLog = path.join(wrapDir, "calls.log");
  const realTmux = execFileSync("which", ["tmux"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(wrapDir, "tmux"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(callLog)}\nexec ${JSON.stringify(realTmux)} "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(wrapDir, "agy"), "#!/bin/sh\necho WORKER_READY:$*\nexec cat\n", { mode: 0o755 });

  const savedPath = process.env.PATH ?? "";
  process.env.PATH = `${wrapDir}:${savedPath}`;

  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const api = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  const ids: string[] = [];
  try {
    for (let i = 0; i < 4; i++) {
      const made = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: tmp, prompt: `w${i}` });
      assert.equal(made.status, 200);
      ids.push(made.json.sessionId as string);
    }
    await new Promise((r) => setTimeout(r, 300));

    // Simulate one full web/ dashboard refresh from cold cache
    tmuxMod.clearCache();
    writeFileSync(callLog, "");
    const tmuxRes = await api("GET", "/api/tmux/sessions");
    assert.equal((tmuxRes.json.sessions as unknown[]).length, 4);
    const activeRes = await api("GET", "/api/sessions/active?detail=1");
    assert.equal((activeRes.json.sessions as unknown[]).length, 4);
    await api("GET", `/api/activity?ids=${encodeURIComponent(ids.join(","))}`);
    for (const id of ids) {
      const sc = await api("GET", `/api/terminal/${id}/screen`);
      assert.equal(sc.status, 200);
      assert.match(sc.json.screen as string, /WORKER_READY/);
    }
    const calls = readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean);
    assert.equal(calls.length, 2, `expected 2 tmux calls for full 4-session refresh, got ${calls.length}:\n${calls.join("\n")}`);

    // Reply invalidates cache immediately so new output is visible without waiting 1s
    assert.equal((await api("POST", `/api/terminal/${ids[0]}/reply`, { text: "fresh_token_123" })).status, 200);
    await new Promise((r) => setTimeout(r, 250));
    const afterReply = await api("GET", `/api/terminal/${ids[0]}/screen`);
    assert.match(afterReply.json.screen as string, /fresh_token_123/);

    // Legacy session without @baton_agent still resolves agent, caches it, and transcript resolves cwd from tmux
    const legacyId = "44444444-4444-4444-8444-444444444444";
    execFileSync(realTmux, ["-L", process.env.BATON_TMUX_SOCKET!, "new-session", "-d", "-s", `mt-${legacyId}`, "-c", tmp, "cat"]);
    execFileSync(realTmux, ["-L", process.env.BATON_TMUX_SOCKET!, "set-environment", "-t", `=mt-${legacyId}`, "MULMOTERMINAL_SESSION_AGENT", "claude"]);
    await new Promise((r) => setTimeout(r, 150));
    const legTrDir = claudeProjectDir(tmp);
    mkdirSync(legTrDir, { recursive: true });
    writeFileSync(path.join(legTrDir, `${legacyId}.jsonl`), JSON.stringify({ type: "user", timestamp: "t0", message: { content: "legacy hello" } }) + "\n");
    tmuxMod.clearCache();
    const list1 = tmuxMod.listSessions();
    assert.equal(list1.find((s) => s.id === legacyId)?.agent, "claude");
    const legTr = await api("GET", `/api/transcript/view?session=${legacyId}`);
    assert.equal((legTr.json.view as { status: string }).status, "ok");
    // Delete legacy session cleanly
    assert.equal((await api("DELETE", `/api/sessions/${legacyId}`)).json.closed, true);
  } finally {
    for (const id of ids) await api("DELETE", `/api/sessions/${id}`);
    process.env.PATH = savedPath;
    server.close();
  }
});
