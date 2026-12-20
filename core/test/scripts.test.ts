import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

type Request = { method: string; url: string; body: Record<string, any> };
async function fixture(t: TestContext, respond: (request: Request) => unknown) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "baton-scripts-"));
  const calls: Request[] = [];
  const server = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const call = { method: req.method!, url: req.url!, body: JSON.parse(data || "{}") };
    calls.push(call);
    const result = respond(call);
    if (!result || (typeof result === "object" && "error" in result)) res.statusCode = 409;
    res.end(JSON.stringify(result ?? { error: "Unexpected request " + call.url }));
  }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const env = { ...process.env, BATON_API_URL: "http://127.0.0.1:" + (server.address() as {port:number}).port,
    BATON_HOME: cwd, BATON_SESSION_ID: "head", BATON_POLL_SECONDS: "0.01" };
  async function run(script: string, ...args: string[]) {
    try {
      const result = await promisify(execFile)("python3", [path.resolve(import.meta.dirname, "../bin", script), ...args],
        { cwd, env, timeout: 15000 });
      return { ...result, code: 0 };
    } catch (err) {
      const result = err as { code: number; stdout: string; stderr: string };
      assert.equal(typeof result.code, "number", String(err));
      return result;
    }
  }
  return { cwd, env, calls, run };
}

test("undo outside Git translates the session's Git error into one sentence", async t => {
  const f = await fixture(t, () => ({ error: "Command failed: git for-each-ref\nfatal: not a git repository (or any of the parent directories): .git\n" }));
  execFileSync("git", ["init", "-q", f.cwd]);
  for (const args of [["--list"], ["--dry-run"], []]) {
    const r = await f.run("undo.py", "worker", ...args);
    assert.notEqual(r.code, 0);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr.trim(), "Thư mục của phiên này không nằm trong kho Git nên không thể quay lại.");
  }
});

test("undo from a non-repository follows the target session, including valid Git sessions", async t => {
  const f = await fixture(t, ({url}) => url === "/api/session/valid/undo" ? { checkpoints: [] }
    : { error: "fatal: not a git repository (or any parent up to mount point /)" });
  const bad = await f.run("undo.py", "outside", "--list");
  assert.notEqual(bad.code, 0);
  assert.equal(bad.stdout, "");
  assert.equal(bad.stderr.trim(), "Thư mục của phiên này không nằm trong kho Git nên không thể quay lại.");
  const good = await f.run("undo.py", "valid", "--list");
  assert.equal(good.code, 0);
  assert.equal(good.stdout.trim(), "Phiên chưa có mốc.");
  assert.equal(good.stderr, "");
  assert.deepEqual(f.calls.map(c => c.url), ["/api/session/outside/undo", "/api/session/valid/undo"]);
});

const dispatch = ["brief.txt", "--title", "Baton - Sửa lỗi", "--worktree", "fix", "--evidence", "review.md"];
const parent = { id: "head", agent: "claude", title: "Điều phối", state: "working" };

test("dispatch signs as caller, ignores background-only activity, then watches the same dialog", async t => {
  const states = [
    { state: "idle" }, { state: "working", background: 1 }, { state: "working" }, { state: "idle", turnComplete: true },
  ];
  let opened = false;
  const f = await fixture(t, ({url}) => {
    if (url === "/api/sessions") {
      opened = true;
      return { sessionId: "child", kind: "dialog", seedRuns: true };
    }
    if (url === "/api/sessions/active?detail=1") return { sessions: opened ?
      [{ id: "child", kind: "dialog", attention: null, tail: ["done"], ...states.shift() }] : [parent] };
  });
  writeFileSync(path.join(f.cwd, "brief.txt"), "Sửa lỗi\nChạy test");
  const r = await f.run("dispatch.py", ...dispatch, "--watch");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^child\n== child done/);
  assert.equal(states.length, 0);
  const posts = f.calls.filter(c => c.method === "POST");
  assert.equal(posts.length, 1);
  const body = posts[0].body;
  assert.deepEqual(body.openedBy, { sessionId: "head", agent: "Claude", name: 'Claude - phiên "Điều phối"' });
  assert.deepEqual([body.cwd, body.worktree, body.title, body.agent, body.run, body.prompt],
    [f.cwd, "fix", "Baton - Sửa lỗi", "auto", true, "Sửa lỗi\nChạy test"]);
  assert.ok(body.accept.doneWhen.length);
  assert.deepEqual(body.accept.evidence, ["review.md"]);
  assert.equal(body.accept.review, false);
});

test("dispatch waits for a terminal busy footer on fallback, without posting twice", async t => {
  let polls = 0;
  const f = await fixture(t, ({url}) => {
    if (url === "/api/sessions") return { sessionId: "child", kind: "terminal", fallbackReason: "driver" };
    if (url === "/api/sessions/active?detail=1") return { sessions: [parent] };
    if (url === "/api/activity?ids=child") return { child: { working: ++polls === 2 } };
  });
  writeFileSync(path.join(f.cwd, "brief.txt"), "Test");
  const r = await f.run("dispatch.py", ...dispatch, "--agent", "copilot");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "child");
  assert.equal(polls, 2);
  assert.deepEqual(f.calls.filter(c => c.method === "POST").map(c => c.body.agent), ["copilot"]);
});

test("dispatch refuses missing signature and never reports a blocked worker as running", async t => {
  const f = await fixture(t, ({url}) => {
    if (url === "/api/sessions") return { sessionId: "child", kind: "dialog" };
    return { sessions: [parent, { id: "child", state: "waiting", attention: "approval" }] };
  });
  writeFileSync(path.join(f.cwd, "brief.txt"), "Test");
  f.env.BATON_SESSION_ID = "";
  assert.notEqual((await f.run("dispatch.py", ...dispatch)).code, 0);
  assert.equal(f.calls.length, 0);
  f.env.BATON_SESSION_ID = "head";
  const r = await f.run("dispatch.py", ...dispatch);
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /child.*approval/);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

async function project(t: TestContext, verdict = "**Kết luận: ĐẠT**", failedSuite = "") {
  const branch = "agent/job";
  const review = { role: "review", status: "passed", turnHead: "", accept: { evidence: ["review.md"] } };
  const f = await fixture(t, ({ url, method }) => {
    if (url === "/api/session/worker/report") return {
      state: "idle", branch, cwd: wt, dirty: [], commitsAhead: [], final: "", agent: "codex",
    };
    if (url === "/api/session/worker") return { lastPrompt: "job" };
    if (url === "/api/conductor") return { boards: [{ head: "worker", items: { reviewer: { ...review, cwd: wt } } }] };
    if (url.startsWith("/api/sessions/active?")) return { sessions: [
      { id: "worker", state: "idle", cwd: wt, kind: "dialog", turnComplete: true },
      { id: "reviewer", state: "idle", cwd: wt, role: "review", openedBy: { sessionId: "worker" } },
      { id: "otherReview", state: "working", cwd: peer, role: "review", openedBy: { sessionId: "peer" } },
      { id: "peer", state: "working", cwd: peer, kind: "dialog" },
      { id: "term", state: "working", cwd: repo },
      { id: "linked", state: "working", kind: "dialog", terminalId: "term", cwd: repo },
      { id: "idle", state: "idle", cwd: repo },
      { id: "head", role: "head", state: "working", cwd: repo },
      { id: "foreign", state: "working", cwd: f.cwd },
    ] };
    if (method === "POST") return { ok: true };
    if (method === "DELETE") return { closed: true };
  });
  const repo = path.join(f.cwd, "repo");
  const origin = path.join(f.cwd, "origin.git");
  const wt = path.join(f.cwd, "worker");
  const peer = path.join(f.cwd, "other");
  const log = path.join(f.cwd, "tests");
  git(f.cwd, "init", "-q", "--bare", "-b", "main", origin);
  git(f.cwd, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "remote", "add", "origin", origin);
  for (const suite of ["core", "web"]) {
    mkdirSync(path.join(repo, suite));
    const testCommand = 'test "$(git branch --show-current)" = main && grep -q worker ../a && echo ' +
      suite + ' >> "' + log + '" && ' + (suite === failedSuite ? "false" : "true");
    writeFileSync(path.join(repo, suite, "package.json"), JSON.stringify({ scripts: { test: testCommand } }));
  }
  writeFileSync(path.join(repo, "a"), "base");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "push", "origin", "main");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "worktree", "add", "-b", branch, wt);
  git(repo, "worktree", "add", "-b", "agent/other", peer);
  writeFileSync(path.join(wt, "a"), "worker");
  writeFileSync(path.join(wt, "review.md"), verdict);
  git(wt, "add", ".");
  git(wt, "commit", "-qm", "job");
  git(wt, "push", "-u", "origin", branch);
  const head = git(wt, "rev-parse", "HEAD");
  const finish = (...args: string[]) => f.run("finish.py", "worker", "--evidence", "review.md", ...args);
  const mutations = () => f.calls.filter(c => c.method !== "GET");
  function intact() {
    assert.equal(git(repo, "rev-parse", "main"), base);
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.equal(git(origin, "rev-parse", "main"), base);
    assert.equal(git(origin, "rev-parse", branch), head);
    assert.equal(git(wt, "rev-parse", "HEAD"), head);
    assert.deepEqual(mutations(), []);
  }
  return { ...f, repo, origin, wt, peer, log, branch, base, head, finish, intact, mutations, review };
}

test("finish previews without side effects, tests merged tree, pushes, closes and notifies only running peers", async t => {
  const p = await project(t);
  const dry = await p.finish("--dry-run");
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /--no-ff/);
  assert.match(dry.stdout, /core.*web/);
  assert.equal(existsSync(p.log), false);
  assert.equal(existsSync(path.join(p.cwd, "baton-core-metrics.jsonl")), false);
  p.intact();
  const r = await p.finish();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(p.log, "utf8"), "core\nweb\n");
  assert.equal(git(p.origin, "log", "-1", "--format=%P"), p.base + " " + p.head);
  assert.equal(git(p.repo, "rev-parse", "main"), git(p.origin, "rev-parse", "main"));
  assert.equal(git(p.origin, "branch", "--list", p.branch), "");
  assert.equal(git(p.repo, "branch", "--list", p.branch), "");
  assert.ok(!existsSync(p.wt) && existsSync(p.peer));
  assert.deepEqual(p.mutations().map(c => c.url).sort(), [
    "/api/chat/sessions/peer/messages", "/api/terminal/term/reply",
    "/api/sessions/reviewer?unlessChecking=1", "/api/sessions/worker?unlessChecking=1",
  ].sort());
  for (const c of p.mutations().filter(c => c.method === "POST")) assert.match(c.body.text, /main đã đổi/);
});

test("finish rejects negative, quoted and superseded verdicts", async t => {
  for (const text of ["CHƯA ĐẠT", "Kết luận: CHƯA ĐẠT\n- Đạt 2/3 tiêu chí", "Cần ghi ĐẠT khi hết lỗi", "ĐẠT\nKết luận cuối: KHÔNG ĐẠT"]) {
    const p = await project(t, text);
    const r = await p.finish();
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /ĐẠT/);
    assert.ok(!existsSync(p.log));
    p.intact();
  }
});

test("finish keeps a queued reviewer and rejects a dirty worker", async t => {
  const p = await project(t);
  p.review.status = "checking";
  assert.equal((await p.finish()).code, 1);
  p.review.status = "passed";
  p.review.turnHead = p.base;
  assert.equal((await p.finish()).code, 1);
  p.review.turnHead = p.head;
  p.review.accept.evidence = ["other.md"];
  assert.equal((await p.finish()).code, 1);
  p.review.accept.evidence = ["review.md"];
  writeFileSync(path.join(p.wt, "local"), "keep");
  assert.equal((await p.finish()).code, 1);
  assert.ok(existsSync(path.join(p.wt, "local")));
  p.intact();
});

test("finish aborts the pending merge on a failed suite, keeps worker and remote branch", async t => {
  for (const suite of ["core", "web"]) {
    const p = await project(t, "ĐẠT", suite);
    const r = await p.finish();
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.equal(readFileSync(p.log, "utf8"), suite === "core" ? "core\n" : "core\nweb\n");
    assert.ok(!existsSync(path.join(p.repo, ".git/MERGE_HEAD")));
    p.intact();
  }
});

test("finish refuses a stale branch and sends conflicting filenames only to its worker", async t => {
  for (const file of ["a", "b"]) {
    const p = await project(t);
    writeFileSync(path.join(p.repo, file), "main");
    git(p.repo, "add", file);
    git(p.repo, "commit", "-qm", "new main");
    git(p.repo, "push", "origin", "main");
    const now = git(p.repo, "rev-parse", "HEAD");
    const r = await p.finish();
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /main/);
    assert.equal(git(p.repo, "rev-parse", "HEAD"), now);
    assert.equal(git(p.repo, "status", "--porcelain"), "");
    assert.equal(git(p.origin, "rev-parse", p.branch), p.head);
    assert.ok(!existsSync(p.log) && !existsSync(path.join(p.repo, ".git/MERGE_HEAD")));
    if (file === "a") {
      assert.deepEqual(p.mutations().map(c => c.url), ["/api/chat/sessions/worker/messages"]);
      assert.match(p.mutations()[0].body.text, /\ba\b/);
    }
  }
});

test("finish preserves the remote branch if another commit has replaced it", async t => {
  const p = await project(t);
  git(p.origin, "update-ref", "refs/heads/" + p.branch, p.base);
  const r = await p.finish();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /origin/);
  assert.equal(git(p.origin, "rev-parse", p.branch), p.base);
  assert.equal(git(p.repo, "rev-parse", "main"), p.base);
  assert.ok(existsSync(p.wt) && !existsSync(p.log));
  assert.deepEqual(p.mutations(), []);
});
