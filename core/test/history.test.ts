import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(path.join(here, ".tmp-history-"));
process.env.BATON_HOME = path.join(work, "baton");
const { HistoryIndex, ftsQuery, projectOf } = await import("../src/history/index.ts");
const { claudeCleanupDays } = await import("../src/history/adapters.ts");
const { configureHistory, historyRoute, liveTranscriptPage, waitHistory } = await import("../src/historyRoutes.ts");
after(() => {
  configureHistory(null);
  rmSync(work, { recursive: true, force: true });
});

const jl = (...xs: unknown[]): string => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
const put = (file: string, body: string | Buffer): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
};
const T = (n: number): string => new Date(Date.UTC(2026, 10, 20, 8, n)).toISOString();

function fake(dir: string) {
  const claude = path.join(dir, "claude");
  const codex = path.join(dir, "codex");
  const copilot = path.join(dir, "copilot");
  const gemini = path.join(dir, "gemini");
  const batonChat = path.join(dir, "baton", "chat");
  const claudeFile = put(
    path.join(claude, "projects", "-home-u-Prompt-Desk", "s1.jsonl"),
    jl(
      { type: "file-history-snapshot", messageId: "x" },
      { type: "user", sessionId: "s1", cwd: "/home/u/baton_old/core.worktrees/multi", timestamp: T(0), message: { role: "user", content: "Cho thêm hạn mức nhiều tài khoản" } },
      { type: "assistant", sessionId: "s1", timestamp: T(1), message: { role: "assistant", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Đã đọc policy.ts" }, { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/x/policy.ts" } }] } },
      { type: "user", sessionId: "s1", timestamp: T(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok", is_error: false }] } },
      { type: "user", sessionId: "s1", isMeta: true, timestamp: T(2), message: { role: "user", content: "<local-command-caveat>x" } },
      { type: "user", sessionId: "s1", isSidechain: true, timestamp: T(2), message: { role: "user", content: "side" } },
      { type: "ai-title", aiTitle: "Hạn mức nhiều tài khoản", sessionId: "s1" },
    ),
  );
  put(path.join(claude, "projects", "-home-u-Prompt-Desk", "empty.jsonl"), jl({ type: "file-history-snapshot" }));
  put(
    path.join(codex, "sessions", "2026", "11", "20", "rollout-a.jsonl"),
    jl(
      { timestamp: T(0), type: "session_meta", payload: { id: "c1", cwd: "/home/u/Prompting", timestamp: T(0) } },
      { timestamp: T(1), type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "secret system" }] } },
      { timestamp: T(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for x" }] } },
      { timestamp: T(2), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Dựng đợt 3 App Kit" }] } },
      { timestamp: T(3), type: "response_item", payload: { type: "custom_tool_call", call_id: "k1", name: "exec", input: "ls" } },
      { timestamp: T(3), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "k1", output: [{ type: "input_text", text: "a.txt" }] } },
      { timestamp: T(4), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Xong, có a.txt" }] } },
    ),
  );
  put(
    path.join(copilot, "session-state", "p1", "events.jsonl"),
    jl(
      { type: "session.start", timestamp: T(0), data: { sessionId: "p1", startTime: T(0), context: { cwd: "/home/u/Beta" } } },
      { type: "user.message", timestamp: T(1), data: { content: "Thư ký ở trang tổng quan" } },
      { type: "assistant.message", timestamp: T(2), data: { content: "", toolRequests: [] } },
      { type: "tool.execution_start", timestamp: T(2), data: { toolCallId: "z1", toolName: "bash", arguments: { command: "git status" } } },
      { type: "tool.execution_complete", timestamp: T(3), data: { toolCallId: "z1", success: false, result: { content: "boom" } } },
      { type: "assistant.message", timestamp: T(4), data: { content: "Đã sửa bộ đếm" } },
    ),
  );
  put(path.join(gemini, "tmp", "proj", ".project_root"), "/home/u/Alpha\n");
  put(
    path.join(gemini, "tmp", "proj", "chats", "session-1.jsonl"),
    jl(
      { sessionId: "g1", startTime: T(0), kind: "main" },
      { id: "1", timestamp: T(0), type: "user", content: [{ text: "<session_context>\nsetup" }] },
      { id: "2", timestamp: T(1), type: "user", content: [{ text: "Kiểm tra phase 2" }] },
      { $set: { lastUpdated: T(1) } },
      { id: "3", timestamp: T(2), type: "gemini", content: "Chỉ đọc một phần" },
    ),
  );
  put(path.join(gemini, "antigravity-cli", "implicit", "0354eb86-dcf6-444c-abe4-06ea8772114a.pb"), Buffer.from([8, 1, 2, 3]));
  put(
    path.join(batonChat, "b1.jsonl"),
    jl({ t: "init", sessionId: "s1", at: 1 }, { t: "user", text: "trùng với s1", at: 2 }, { t: "text", text: "trả lời", at: 3 }, { t: "turn_end", ok: true, at: 4 }),
  );
  put(path.join(batonChat, "b1.meta.json"), JSON.stringify({ id: "b1", agent: "claude", cwd: "/home/u/baton_old", title: null }));
  put(
    path.join(batonChat, "b2.jsonl"),
    jl({ t: "init", sessionId: "none", at: 1 }, { t: "user", text: "chat riêng của Baton", at: 2 }, { t: "text_delta", text: "x", at: 3 }, { t: "text", text: "ok", at: 4 }),
  );
  put(path.join(batonChat, "b2.meta.json"), JSON.stringify({ id: "b2", agent: "codex", cwd: "/home/u/Beta", title: "Hộp thoại Beta" }));
  const roots = { claude: [claude], codex: [codex], copilot: [copilot], gemini: [gemini], antigravity: [gemini], baton: [batonChat] };
  return { roots, claudeFile, claude };
}

test("projectOf and ftsQuery", () => {
  assert.equal(projectOf("/home/u/baton_old/core.worktrees/multi"), "baton_old");
  assert.equal(projectOf("/home/u/Prompting/.claude/worktrees/x"), "Prompting");
  assert.equal(projectOf("/home/u/Beta"), "Beta");
  assert.equal(projectOf(null), null);
  assert.equal(ftsQuery('hạn mức "x" OR *'), '"hạn" "mức" "x" "OR"*');
  assert.equal(ftsQuery("***"), null);
});

test("indexes every agent, searches with and without diacritics, hides empties and duplicates", async () => {
  const dir = mkdtempSync(path.join(work, "a-"));
  const { roots } = fake(dir);
  const h = new HistoryIndex({ home: path.join(dir, "baton"), roots });
  await h.refresh();
  const all = h.list();
  assert.equal(all.total, 6, all.items.map((i) => i.key).join(","));
  const by = Object.fromEntries(all.items.map((i) => [i.key, i]));
  assert.deepEqual(Object.keys(by).sort(), ["antigravity:0354eb86-dcf6-444c-abe4-06ea8772114a", "baton:b2", "claude:s1", "codex:c1", "copilot:p1", "gemini:g1"]);
  assert.equal(by["claude:s1"].title, "Hạn mức nhiều tài khoản");
  assert.equal(by["claude:s1"].project, "baton_old");
  assert.equal(by["claude:s1"].turns, 1);
  assert.equal(by["claude:s1"].edits, 1);
  assert.equal(by["codex:c1"].title, "Dựng đợt 3 App Kit");
  assert.equal(by["gemini:g1"].cwd, "/home/u/Alpha");
  assert.equal(by["gemini:g1"].partial, true);
  assert.equal(by["antigravity:0354eb86-dcf6-444c-abe4-06ea8772114a"].partial, true);
  assert.equal(by["baton:b2"].agent, "codex");
  assert.equal(by["baton:b2"].title, "Hộp thoại Beta");

  const hit = h.list({ q: "han muc tai khoan" });
  assert.deepEqual(hit.items.map((i) => i.key), ["claude:s1"]);
  assert.match(hit.items[0].snippet ?? "", /\u0001/);
  assert.deepEqual(h.list({ q: "tài kho" }).items.map((i) => i.key), ["claude:s1"], "last word is a prefix");
  assert.equal(h.list({ q: "secret system" }).total, 0, "developer text is not indexed");
  assert.deepEqual(h.list({ agents: ["codex", "copilot"] }).items.map((i) => i.agent).sort(), ["codex", "codex", "copilot"]);
  assert.equal(h.list({ project: "Beta" }).total, 2);
  assert.equal(h.list({ edits: true }).total, 1);
  assert.equal(h.list({ since: Date.UTC(2027, 0, 1) }).total, 0);
  assert.equal(h.list({ limit: 2, offset: 4 }).items.length, 2);
  h.close();
});

test("detail: compact turns, tool results joined, paging from the end", async () => {
  const dir = mkdtempSync(path.join(work, "b-"));
  const { roots } = fake(dir);
  const h = new HistoryIndex({ home: path.join(dir, "baton"), roots });
  await h.refresh();
  const c = await h.get("claude:s1");
  assert.deepEqual(c?.turns.map((t) => [t.role, t.tool ?? t.text]), [["user", "Cho thêm hạn mức nhiều tài khoản"], ["assistant", "Đã đọc policy.ts"], ["tool", "Edit"]]);
  assert.equal(c?.turns[2].text, "ok");
  assert.equal(c?.turns[2].input, "/x/policy.ts");
  const x = await h.get("codex:c1");
  assert.deepEqual(x?.turns.map((t) => t.role), ["user", "tool", "assistant"]);
  assert.equal(x?.turns[1].text, "a.txt");
  const p = await h.get("copilot:p1");
  assert.deepEqual(p?.turns.map((t) => t.role), ["user", "tool", "assistant"]);
  assert.equal(p?.turns[1].error, true);
  assert.deepEqual((await h.get("gemini:g1"))?.turns.map((t) => t.text), ["Kiểm tra phase 2", "Chỉ đọc một phần"]);
  assert.deepEqual((await h.get("antigravity:0354eb86-dcf6-444c-abe4-06ea8772114a"))?.turns, []);
  assert.deepEqual((await h.get("baton:b2"))?.turns.map((t) => t.text), ["chat riêng của Baton", "ok"]);
  const page = await h.get("claude:s1", 3, 2);
  assert.deepEqual([page?.start, page?.total, page?.turns.length], [1, 3, 2]);
  assert.equal(await h.get("nope:x"), null);
  h.close();
});

test("snapshot survives the CLI deleting the source; incremental pass re-reads only changed files; sources untouched", async () => {
  const dir = mkdtempSync(path.join(work, "c-"));
  const { roots, claudeFile } = fake(dir);
  const home = path.join(dir, "baton");
  const h = new HistoryIndex({ home, roots });
  await h.refresh();
  const before = readFileSync(claudeFile, "utf8");
  const mt = statSync(claudeFile).mtimeMs;
  assert.equal(h.list({ q: "policy" }).items[0].backedUp, true);
  assert.ok(readdirSync(path.join(home, "history-snapshot", "claude")).length === 2, "every transcript is copied, once per file");

  const snapDir = path.join(home, "history-snapshot", "claude");
  const copied = statSync(path.join(snapDir, readdirSync(snapDir)[0])).mtimeMs;
  await h.refresh();
  assert.equal(statSync(path.join(snapDir, readdirSync(snapDir)[0])).mtimeMs, copied, "unchanged file is not copied again");

  appendFileSync(claudeFile, jl({ type: "user", sessionId: "s1", timestamp: T(9), message: { role: "user", content: "thêm một lượt mới" } }));
  utimesSync(claudeFile, new Date(), new Date(Date.now() + 5000));
  await h.refresh();
  assert.equal(h.list({ q: "lượt mới" }).total, 1);
  assert.equal(h.list().items.find((i) => i.key === "claude:s1")?.turns, 2);

  unlinkSync(claudeFile);
  await h.refresh();
  const gone = h.list().items.find((i) => i.key === "claude:s1");
  assert.equal(gone?.gone, true);
  assert.equal(gone?.backedUp, true);
  const d = await h.get("claude:s1");
  assert.equal(d?.from, "snapshot");
  assert.equal(d?.turns.at(-1)?.text, "thêm một lượt mới");
  assert.equal(h.list({ q: "policy" }).total, 1, "search still finds a deleted session");
  assert.ok(before.length > 0 && mt > 0);
  h.close();
});

test("a Baton chat whose CLI transcript is gone is listed again", async () => {
  const dir = mkdtempSync(path.join(work, "d-"));
  const { roots, claudeFile } = fake(dir);
  rmSync(path.join(dir, "baton", "history.sqlite"), { force: true });
  unlinkSync(claudeFile);
  const h = new HistoryIndex({ home: path.join(dir, "baton"), roots });
  await h.refresh();
  assert.ok(h.list().items.some((i) => i.key === "baton:b1"));
  assert.ok(!h.list().items.some((i) => i.key === "claude:s1"));
  h.close();
});

test("progress reports per-source files and a finished state", async () => {
  const dir = mkdtempSync(path.join(work, "e-"));
  const { roots } = fake(dir);
  const h = new HistoryIndex({ home: path.join(dir, "baton"), roots });
  assert.equal(h.status().state, "idle");
  const run = h.refresh();
  assert.equal(h.status().state, "running");
  await run;
  const s = h.status();
  assert.equal(s.state, "idle");
  assert.ok(s.finishedAt);
  const cl = s.sources.find((x) => x.agent === "claude")!;
  assert.deepEqual([cl.files, cl.done, cl.sessions], [2, 2, 1]);
  assert.equal(s.sources.find((x) => x.agent === "antigravity")?.sessions, 1);
  h.close();
});

test("claudeCleanupDays reads settings.json and nothing else", () => {
  const dir = mkdtempSync(path.join(work, "f-"));
  assert.equal(claudeCleanupDays(dir), null);
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ cleanupPeriodDays: 3650 }));
  assert.equal(claudeCleanupDays(dir), 3650);
});

test("routes: list, status, detail, errors", async () => {
  const dir = mkdtempSync(path.join(work, "g-"));
  const { roots } = fake(dir);
  process.env.BATON_HOME = path.join(dir, "baton");
  configureHistory(roots);
  assert.equal(await historyRoute("GET", "/api/other", new URLSearchParams()), undefined);
  await waitHistory();
  const list: any = await historyRoute("GET", "/api/history", new URLSearchParams("q=Dựng&agent=codex,bogus"));
  assert.deepEqual(list.items.map((i: any) => i.key), ["codex:c1"]);
  const status: any = await historyRoute("GET", "/api/history/status", new URLSearchParams());
  assert.equal(status.agents.claude, 1);
  assert.equal(status.cleanup.effective > 0, true);
  assert.ok(status.snapshotBytes > 0);
  const det: any = await historyRoute("GET", `/api/history/${encodeURIComponent("codex:c1")}`, new URLSearchParams());
  assert.equal(det.turns.length, 3);
  assert.equal(det.resumable, false);
  await assert.rejects(() => historyRoute("GET", "/api/history/nope", new URLSearchParams()), /no such history entry/);
  await assert.rejects(() => historyRoute("DELETE", "/api/history", new URLSearchParams()), /method not allowed/);
});

test("live: the terminal session's own transcript, matched by agent, folder and start time", async () => {
  const dir = mkdtempSync(path.join(work, "l-"));
  const { roots } = fake(dir);
  configureHistory(roots);
  const since = Date.now() - 60_000;
  const q = (s: string): Promise<any> => historyRoute("GET", "/api/history/live", new URLSearchParams(s));
  const cp: any = await q(`agent=copilot&cwd=${encodeURIComponent("/home/u/Beta")}&since=${since}`);
  assert.equal(cp.found, true);
  assert.deepEqual(cp.turns.map((t: any) => t.role), ["user", "tool", "assistant"]);
  assert.equal(cp.partial, false);
  const other: any = await q(`agent=copilot&cwd=/home/u/Alpha&since=${since}`);
  assert.equal(other.found, false);
  const old: any = await q(`agent=codex&cwd=/home/u/Prompting&since=${Date.now() + 60_000}`);
  assert.equal(old.found, false);
  const cx: any = await q(`agent=codex&cwd=/home/u/Prompting&since=${since}&limit=1`);
  assert.deepEqual([cx.turns.length, cx.total], [1, 3]);
  const agy: any = await q(`agent=antigravity&cwd=/x&since=${since}`);
  assert.equal(agy.supported, false);
  await assert.rejects(() => q("agent=bogus&cwd=/x&since=1"), /bad agent/);
});

test("terminal chat tab: codex/copilot turns in the transcript view shape; picks the session that started nearest", async () => {
  const dir = mkdtempSync(path.join(work, "v-"));
  const { roots } = fake(dir);
  put(
    path.join(roots.copilot[0], "session-state", "p2", "events.jsonl"),
    jl(
      { type: "session.start", timestamp: T(30), data: { sessionId: "p2", startTime: T(30), context: { cwd: "/home/u/Beta" } } },
      { type: "user.message", timestamp: T(31), data: { content: "Phiên thứ hai" } },
    ),
  );
  configureHistory(roots);
  const first: any = await liveTranscriptPage("copilot", "/home/u/Beta", Date.parse(T(0)), null);
  assert.equal(first.view.status, "ok");
  assert.deepEqual(first.view.turns[0].rows.map((r: any) => [r.kind, r.text]), [["user", "Thư ký ở trang tổng quan"], ["tool", "bash git status"], ["assistant", "Đã sửa bộ đếm"]]);
  assert.equal(first.view.turns[0].rows[1].call, true);
  const second: any = await liveTranscriptPage("copilot", "/home/u/Beta", Date.parse(T(29)), null);
  assert.equal(second.view.turns[0].rows[0].text, "Phiên thứ hai");
  const resumed: any = await liveTranscriptPage("copilot", "/home/u/Beta", Date.now() + 60_000, null, "p1");
  assert.deepEqual(resumed.view, first.view);
  assert.equal((await liveTranscriptPage("copilot", "/home/u/Beta", 0, null, "missing")).view.status, "none");
  assert.equal((await liveTranscriptPage("copilot", "/nowhere", 0, null)).view.status, "none");
  assert.equal((await liveTranscriptPage("antigravity", "/x", 0, null)).view.status, "not-supported");
});
