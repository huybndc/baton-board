import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-report-")));
process.env.BATON_HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.BATON_AGY_CONVERSATIONS = path.join(tmp, "agy");
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-report-test-${process.pid}`;

const { createServer } = await import("../src/server.ts");
const { trustAgyFolders } = await import("../src/trust.ts");
const { cleanLines } = await import("../src/screen.ts");
const { claudeFinal } = await import("../src/transcript.ts");
const { agyFinal, findAgyConversation } = await import("../src/usage.ts");
const { clipFinal, FINAL_MAX } = await import("../src/report.ts");
const { claudeProjectDir } = await import("../src/paths.ts");

const settings = process.env.BATON_AGY_SETTINGS;
const trusted = (): string[] => (JSON.parse(readFileSync(settings, "utf8")) as { trustedWorkspaces: string[] }).trustedWorkspaces;
const savedPath = process.env.PATH ?? "";
let base = "";
let server: ReturnType<typeof createServer>;

before(async () => {
  const bin = path.join(tmp, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nprintf '╭──────╮\\n│ Báo ngắn: xong │\\n╰──────╯\\n? for shortcuts\\n'\nexec sleep 60\n", { mode: 0o755 });
  process.env.PATH = `${bin}:${savedPath}`;
  // keeps the private tmux server up: one that exits with its last session races the next spawn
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
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};

function makeRepo(name: string): { dir: string; git: (cwd: string, ...a: string[]) => string } {
  const dir = path.join(tmp, name);
  mkdirSync(dir);
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" }).toString().trim();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "root");
  return { dir, git };
}

test("trust folders: adds on request, keeps mode, never root/home, a broken or missing file", () => {
  const f = path.join(tmp, "t.json");
  writeFileSync(f, JSON.stringify({ other: 1 }));
  chmodSync(f, 0o600);
  assert.equal(trustAgyFolders(["/p/a", "/p/a"], f), true);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), { other: 1, trustedWorkspaces: ["/p/a"] });
  assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(trustAgyFolders(["/", os.homedir()], f), false);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).trustedWorkspaces, ["/p/a"]);
  for (const broken of ["{broken", '{"trustedWorkspaces":"x"}', "[]"]) {
    writeFileSync(f, broken);
    assert.equal(trustAgyFolders(["/p/b"], f), false);
    assert.equal(readFileSync(f, "utf8"), broken);
  }
  assert.equal(trustAgyFolders(["/p/b"], path.join(tmp, "missing.json")), false);
});

test("POST /api/sessions: only trust: true adds an untrusted repo", async () => {
  const { dir } = makeRepo("trust-repo");
  writeFileSync(settings, JSON.stringify({ trustedWorkspaces: [] }));
  const open = async (extra: object) => {
    const r = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: dir, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await api("DELETE", `/api/sessions/${r.json.sessionId}`);
    return r.json;
  };
  for (const trust of [undefined, false, "true", 1]) {
    const made = await open({ trust, worktree: "no trust" });
    assert.equal("trusted" in made, false);
  }
  await open({});
  assert.deepEqual(trusted(), []);
  const made = await open({ trust: true, worktree: "vouched" });
  assert.equal(made.trusted, true);
  assert.deepEqual(trusted(), [dir, made.worktree.path]);
  const plain = makeRepo("trust-plain").dir;
  assert.equal((await open({ trust: true, cwd: plain })).trusted, true);
  assert.deepEqual(trusted().slice(2), [plain]);
  await open({ trust: true, agent: "claude", cwd: makeRepo("trust-claude").dir });
  assert.equal(trusted().length, 3);
});

test("report: worktree commits, dirty files, claude usage and last words", async () => {
  const { dir, git } = makeRepo("claude-repo");
  const forkedAt = git(dir, "rev-parse", "HEAD");
  const made = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: dir, prompt: "task one", worktree: "report me" });
  const id = made.json.sessionId as string;
  const wt = made.json.worktree.path as string;
  assert.equal(made.json.worktree.base, forkedAt);
  git(dir, "commit", "-q", "--allow-empty", "-m", "main moved on");
  git(wt, "commit", "-q", "--allow-empty", "-m", "first\tstep");
  git(wt, "mv", "a.txt", "b.txt");
  git(wt, "commit", "-q", "-m", "second");
  writeFileSync(path.join(wt, "b.txt"), "two\n");
  writeFileSync(path.join(wt, "mới tạo.txt"), "x\n");
  const tr = claudeProjectDir(wt);
  mkdirSync(tr, { recursive: true });
  const say = (mid: string, content: object[], extra = {}) => JSON.stringify({ type: "assistant", message: { id: mid, content, usage: { input_tokens: 1, output_tokens: 2 } }, ...extra });
  writeFileSync(
    path.join(tr, `${id}.jsonl`),
    [
      say("m1", [{ type: "text", text: "Đang đọc." }]),
      say("m2", [{ type: "text", text: "Đã xong." }]),
      say("m2", [{ type: "text", text: "Test 3/3." }]),
      say("m2", [{ type: "tool_use", name: "Bash", input: {} }]),
      say("s1", [{ type: "text", text: "subagent" }], { isSidechain: true }),
      "{bad",
    ].join("\n"),
  );
  assert.equal(claudeFinal(id, wt), "Đã xong.\nTest 3/3.");
  const r = (await api("GET", `/api/session/${id}/report`)).json;
  assert.deepEqual([r.agent, r.cwd, r.branch, r.base], ["claude", wt, "agent/report-me", forkedAt]);
  assert.deepEqual(r.commitsAhead.map((c: { subject: string }) => c.subject), ["second", "first\tstep"]);
  assert.match(r.commitsAhead[0].sha, /^[0-9a-f]{7,}$/);
  assert.deepEqual(r.dirty.sort(), ["b.txt", "mới tạo.txt"]);
  assert.equal(r.usage.calls, 3);
  assert.equal(r.final, "Đã xong.\nTest 3/3.");
  assert.equal(r.state, "idle");
  // a session started by an older core has no base in its meta: the branch's creation commit stands in
  const metaFile = path.join(tmp, "baton-core-sessions.json");
  const meta = JSON.parse(readFileSync(metaFile, "utf8"));
  delete meta[id].worktree.base;
  writeFileSync(metaFile, JSON.stringify(meta));
  assert.equal((await api("GET", `/api/session/${id}/report`)).json.base, forkedAt);
  await api("DELETE", `/api/sessions/${id}`);
  assert.equal((await api("GET", `/api/session/00000000-0000-4000-8000-000000000000/report`)).status, 404);
  assert.equal((await api("GET", "/api/session/nope/report")).status, 400);
});

// protobuf helpers: field f, varint v / length-delimited bytes
const vi = (n: number): number[] => { const o: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; o.push(b); } while (n); return o; };
const fv = (f: number, v: number): number[] => [...vi(f * 8), ...vi(v)];
const fb = (f: number, b: number[]): number[] => [...vi(f * 8 + 2), ...vi(b.length), ...b];
const str = (s: string): number[] => [...Buffer.from(s, "utf8")];

function agyDb(name: string, cwd: string, steps: [number, number[]][]): string {
  const dir = process.env.BATON_AGY_CONVERSATIONS as string;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.db`);
  const db = new DatabaseSync(file);
  db.exec("create table gen_metadata (idx integer, data blob); create table steps (idx integer, step_type integer, step_payload blob)");
  db.prepare("insert into gen_metadata values (0, ?)").run(Uint8Array.from(fb(1, fb(4, [...fv(2, 7), ...fv(3, 3)]))));
  db.prepare("insert into steps values (0, 14, ?)").run(Buffer.from(`file://${cwd}\n`));
  steps.forEach(([type, bytes], i) => db.prepare("insert into steps values (?, ?, ?)").run(i + 1, type, Uint8Array.from(bytes)));
  db.close();
  return file;
}

test("antigravity final: last response with words; a longer-named worktree is another session", () => {
  const long = "Dòng dài ".repeat(40).trim();
  const file = agyDb("conv-fix", "/w/fix", [
    [15, [...fv(1, 15), ...fb(20, fb(1, str("cũ")))]],
    [15, fb(20, [...fb(1, str("raw")), ...fb(8, str(long))])],
    [15, fb(20, [...fb(3, str("thinking only")), ...fb(7, fb(2, str("run_command")))])],
    [132, fb(20, fb(1, str("tool output")))],
  ]);
  assert.equal(agyFinal(file), long);
  assert.equal(agyFinal(agyDb("conv-none", "/w/none", [[132, [1]]])), "");
  assert.equal(agyFinal(path.join(tmp, "missing.db")), "");
  agyDb("conv-fix-2", "/w/fix-2", []);
  assert.equal(path.basename(findAgyConversation("/w/fix", 0) ?? ""), "conv-fix.db");
  assert.equal(path.basename(findAgyConversation("/w/fix-2", 0) ?? ""), "conv-fix-2.db");
  // Antigravity's folder record wins over a newer conversation that merely mentions the folder
  const cache = path.join(tmp, "cache");
  mkdirSync(cache);
  agyDb("conv-other", "/w/other", [[132, [...str("/w/fix /w/unrecorded ")]]]);
  writeFileSync(path.join(cache, "last_conversations.json"), JSON.stringify({ "/w/fix": "conv-fix", "/w/other": "conv-other" }));
  assert.equal(path.basename(findAgyConversation("/w/fix", 0) ?? ""), "conv-fix.db");
  assert.equal(findAgyConversation("/w/unrecorded", 0), null);
  rmSync(cache, { recursive: true });
});

test("report: antigravity words from its database; other agents from the cleaned screen", async () => {
  const dir = makeRepo("agy-repo").dir;
  const agy = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: dir })).json.sessionId as string;
  agyDb("conv-live", dir, [[15, fb(20, fb(1, str("Xong từ DB.")))]]);
  const r = (await api("GET", `/api/session/${agy}/report`)).json;
  assert.deepEqual([r.final, r.usage.total, r.base, r.commitsAhead, r.branch], ["Xong từ DB.", 10, null, [], "main"]);
  // Codex never works without a quota reading, so this one gets a manual figure
  await api("PUT", "/api/baton/usage", { agent: "codex", percent: 10 });
  const codex = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "codex", cwd: tmp })).json.sessionId as string;
  await new Promise((res) => setTimeout(res, 400));
  const c = (await api("GET", `/api/session/${codex}/report`)).json;
  assert.deepEqual([c.final, c.usage, c.branch, c.dirty], ["Báo ngắn: xong", null, null, []]);
  for (const id of [agy, codex]) await api("DELETE", `/api/sessions/${id}`);
  mkdirSync(path.join(tmp, "ended"), { recursive: true });
  writeFileSync(path.join(tmp, "ended", `${codex}.screen`), "ĐẠT: kiểm độc lập hoàn tất\n");
  const closed = (await api("GET", `/api/session/${codex}/report`)).json;
  assert.equal(closed.state, "gone");
  assert.match(closed.final, /ĐẠT: kiểm độc lập hoàn tất/);
});

test("final text: clipped to the limit, screen frames removed", () => {
  const clipped = clipFinal(`HEAD${"x".repeat(4000)}TAIL`);
  assert.equal(clipped.length, FINAL_MAX);
  assert.ok(clipped.startsWith("HEAD") && clipped.endsWith("TAIL"));
  const screen = ["● Báo ngắn:", "  - test 3/3", "✻ Cooked for 8m · done", "* Considering… (21s · ↓ 2k tokens)", "  ⎿  Tip: x", "─".repeat(20), "❯ ", "─".repeat(20), "  ⏵⏵ auto mode on (shift+tab to cycle)"].join("\n");
  assert.deepEqual(cleanLines(screen), ["● Báo ngắn:", "  - test 3/3"]);
});
