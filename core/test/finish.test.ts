import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-finish-")));
process.env.BATON_HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.BATON_TMUX_SOCKET = `baton-finish-test-${process.pid}`;

const { createServer } = await import("../src/server.ts");
const { createWorktree, readMeta } = await import("../src/sessions.ts");
const { claudeProjectDir, sessionsFile } = await import("../src/paths.ts");
type Conductor = import("../src/conductor.ts").Conductor;

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
let base = "";
let server: ReturnType<typeof createServer>;

before(async () => {
  server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

const python = (script: string, args: string[], env: Record<string, string>): Promise<{ code: number; lines: string[] }> =>
  new Promise((resolve) => {
    execFile("python3", [path.join(bin, script), ...args], { env: { ...process.env, ...env }, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? Number(err.code ?? -1) : 0, lines: `${stdout}${stderr}`.trimEnd().split("\n") });
    });
  });
const finish = (...args: string[]) => python("finish.py", args, { BATON_API_URL: base });

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { stdio: "pipe" }).toString().trim();

/** A repo with one worker worktree holding one commit, and a session record pointing at it. */
function worker(n: number, commit = true) {
  const repo = path.join(tmp, `repo${n}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "root");
  const wt = createWorktree(repo, `job ${n}`, "HEAD");
  assert.ok(wt);
  if (commit) {
    writeFileSync(path.join(wt.path, "a.txt"), "from worker\n");
    git(wt.path, "commit", "-q", "-am", "worker change");
  }
  const id = `${n}0000000-0000-4000-8000-000000000000`;
  const all = readMeta();
  all[id] = { agent: "claude", cwd: wt.path, prompt: `job ${n}\ndetails`, createdAt_ms: Date.now(), worktree: wt };
  writeFileSync(sessionsFile(), JSON.stringify(all));
  const tr = claudeProjectDir(wt.path);
  mkdirSync(tr, { recursive: true });
  const text = Array.from({ length: 40 }, (_, i) => `report line ${i}`).join("\n");
  writeFileSync(path.join(tr, `${id}.jsonl`), JSON.stringify({ type: "assistant", message: { id: "m", content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 20 } } }));
  return { repo, wt, id };
}
const metrics = () => readFileSync(path.join(tmp, "baton-core-metrics.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("all checks pass: summary lines, --no-ff merge, metrics, close", async () => {
  const { repo, id } = worker(1);
  const r = await finish(id, "--check", "echo tsc fine # tsc", "--check", "printf 'ℹ tests 200\\nℹ pass 200\\n' # npm test", "--check", "true # npm run build", "--merge-into", "main", "--close");
  const out = r.lines.join("\n");
  assert.equal(r.code, 0, out);
  assert.ok(r.lines.length <= 25, out);
  for (const line of ["tsc ok", "tests 200/200", "build ok", "closed"]) assert.ok(r.lines.includes(line), out);
  assert.match(out, /merged agent\/job-1 → main/);
  assert.match(r.lines[0], /^== 10000000 claude gone agent\/job-1 - \+1 commit - 0 .*30 tok/);
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Merge branch 'agent/job-1' into main");
  assert.equal(git(repo, "rev-list", "--parents", "-n1", "HEAD").split(" ").length, 3);
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf8"), "from worker\n");
  assert.deepEqual([readMeta()[id]?.ended?.cause, readMeta()[id]?.ended?.by], ["closed", "api"]);
  const row = metrics().at(-1);
  assert.deepEqual([row.id, row.agent, row.task, row.merged, row.usage.total], [id, "claude", "job 1", true, 30]);
  assert.deepEqual(row.checks.map((c: { ok: boolean }) => c.ok), [true, true, true]);
});

test("a failing check: last 20 lines, no merge, session kept", async () => {
  const { repo, id } = worker(2);
  const before = git(repo, "rev-parse", "HEAD");
  const r = await finish(id, "--check", "true # tsc", "--check", "for i in $(seq 1 60); do echo out$i; done; false # npm test", "--check", "true # build", "--merge-into", "main", "--close");
  const out = r.lines.join("\n");
  assert.equal(r.code, 1, out);
  assert.ok(r.lines.length <= 25, out);
  assert.equal(r.lines[1], "tests FAIL (exit 1) - tsc ok - build ok", out);
  assert.deepEqual(r.lines.filter((l) => /^out\d+$/.test(l)), Array.from({ length: 20 }, (_, i) => `out${41 + i}`));
  assert.match(out, /KHÔNG merge: có kiểm lỗi; giữ phiên/);
  assert.equal(git(repo, "rev-parse", "HEAD"), before);
  assert.ok(readMeta()[id]);
  assert.equal(metrics().at(-1).merged, false);
  const many = await finish(id, ...Array.from({ length: 40 }, () => ["--check", "false"]).flat());
  assert.ok(many.lines.length <= 25);
});

test("conflict: listed, merge undone, nothing resolved", async () => {
  const { repo, id } = worker(3);
  writeFileSync(path.join(repo, "a.txt"), "from main\n");
  git(repo, "commit", "-q", "-am", "main change");
  const before = git(repo, "rev-parse", "HEAD");
  const r = await finish(id, "--merge-into", "main", "--close");
  const out = r.lines.join("\n");
  assert.equal(r.code, 1, out);
  assert.match(out, /XUNG ĐỘT.*\n {2}a\.txt/);
  assert.equal(git(repo, "rev-parse", "HEAD"), before);
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.ok(readMeta()[id]);
});

test("refuses: wrong branch, dirty main, dirty worktree, no commit, unknown session", async () => {
  const { repo, wt, id } = worker(4);
  const refused = async (why: RegExp, target = "main") => {
    const r = await finish(id, "--merge-into", target);
    assert.equal(r.code, 1, r.lines.join("\n"));
    assert.match(r.lines.join("\n"), why);
  };
  await refused(/đang ở 'main', không phải 'release'/, "release");
  writeFileSync(path.join(repo, "a.txt"), "local edit\n");
  await refused(/checkout chính còn thay đổi/);
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf8"), "local edit\n");
  git(repo, "checkout", "-q", "a.txt");
  writeFileSync(path.join(wt.path, "new.txt"), "x");
  await refused(/worktree còn file chưa commit/);
  rmSync(path.join(wt.path, "new.txt"));
  // HEAD moving while the checks run is not merged unchecked
  const moved = await finish(id, "--check", "git -c user.name=t -c user.email=t@t commit -q --allow-empty -m late", "--merge-into", "main");
  assert.match(moved.lines.join("\n"), /HEAD của worktree đổi/);
  const empty = worker(5, false);
  const none = await finish(empty.id, "--merge-into", "main");
  assert.match(none.lines.join("\n"), /không có commit mới/);
  const missing = await finish("90000000-0000-4000-8000-000000000000");
  assert.equal(missing.code, 2);
  assert.match(missing.lines[0], /404/);
  assert.ok(existsSync(wt.path));
});

test("--close waits while Baton checks the session or holds it in the check queue, unless forced", async () => {
  const { id } = worker(7);
  const items: Record<string, { sessionId: string; status: string; checkingSince_ms: number | null }> = { [id]: { sessionId: id, status: "checking", checkingSince_ms: null } };
  const fake = { list: () => [{ head: "70000000-0000-4000-8000-00000000000f", items }] } as unknown as Conductor;
  const s = createServer({ conductor: fake }).listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  try {
    const queued = await python("finish.py", [id, "--close"], { BATON_API_URL: url });
    assert.equal(queued.code, 1, queued.lines.join("\n"));
    assert.match(queued.lines.join("\n"), /giữ phiên: Baton còn giữ phiên trong hàng kiểm.*--force-close/);
    assert.ok(readMeta()[id]);
    items[id].checkingSince_ms = Date.now();
    const checking = await python("finish.py", [id, "--close"], { BATON_API_URL: url });
    assert.equal(checking.code, 1);
    assert.match(checking.lines.join("\n"), /giữ phiên: Baton đang kiểm phiên này/);
    assert.ok(readMeta()[id]);
    // the server decides in the same step as the close, so no check can start in between
    const guarded = await fetch(`${url}/api/sessions/${id}?unlessChecking=1`, { method: "DELETE" });
    assert.equal(guarded.status, 409);
    assert.ok(readMeta()[id]);
    const forced = await python("finish.py", [id, "--close", "--force-close"], { BATON_API_URL: url });
    assert.equal(forced.code, 0, forced.lines.join("\n"));
    assert.ok(forced.lines.includes("closed"));
  } finally {
    s.close();
  }
});

test("watch.py: a finished session prints at most 12 lines without frames", async () => {
  const id = "60000000-0000-4000-8000-000000000000";
  let polls = 0;
  const screen = [...Array.from({ length: 30 }, (_, i) => `step ${i}`), "● Báo ngắn:", "  - test 3/3", "✻ Cooked for 8m · done", "─".repeat(40), "> ", "─".repeat(40), "? for shortcuts"].join("\n");
  const fake = http.createServer((req, res) => {
    const body = req.url?.startsWith("/api/terminal/") ? { screen } : { sessions: [{ id, state: polls++ === 0 ? "working" : "idle", attention: null, tail: ["tail"] }] };
    res.end(JSON.stringify(body));
  });
  fake.listen(0, "127.0.0.1");
  await new Promise((r) => fake.once("listening", r));
  const r = await python("watch.py", [id], { BATON_API_URL: `http://127.0.0.1:${(fake.address() as { port: number }).port}`, BATON_POLL_SECONDS: "0.05" });
  fake.close();
  assert.equal(r.lines[0], "== 60000000 done");
  assert.equal(r.lines.length, 13);
  assert.equal(r.lines[1], "   | step 20");
  assert.deepEqual(r.lines.slice(-2), ["   | ● Báo ngắn:", "   |   - test 3/3"]);
});
