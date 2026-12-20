import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-cond-api-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-cond-test-${process.pid}`;

const { createServer, newConductor } = await import("../src/server.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

// A real tmux session, a real check command and the real HTTP gate; only the agent is a stand-in.
test("API: a child needs acceptance, only allowed checks run, and a planted failure is caught", async () => {
  const fakeBin = path.join(tmp, "bin");
  const repo = path.join(tmp, "Repo");
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(repo);
  writeFileSync(path.join(fakeBin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  writeFileSync(path.join(tmp, "baton-policy.json"), JSON.stringify({ conductor: { checks: { Repo: { good: "touch ran-good", planted: "echo planted-bug; exit 1" } } } }));
  process.env.PATH = `${fakeBin}:${process.env.PATH ?? ""}`;
  const conductor = newConductor();
  const server = createServer({ conductor }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (p: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const opened: string[] = [];
  try {
    const head = (await post("/api/sessions", { role: "head", openedBy: { agent: "Claude desktop", sessionId: "outside" }, agent: "antigravity", cwd: repo })).json.sessionId as string;
    opened.push(head);
    const child = (extra: object) => post("/api/sessions", { agent: "antigravity", cwd: repo, openedBy: { agent: "head", sessionId: head }, ...extra });
    const bare = await child({});
    assert.equal(bare.status, 409);
    assert.match(bare.json.error, /tiêu chí nghiệm thu/);
    const evil = await child({ accept: { doneWhen: ["x"], check: ["rm -rf /"] } });
    assert.equal(evil.status, 400);
    for (const evidence of ["/tmp/proof.md", "tests/e2e/flow.spec.js", "src/server.ts"]) {
      const weak = await child({ accept: { doneWhen: ["x"], evidence: [evidence] } });
      assert.equal(weak.status, 400, evidence);
      assert.match(weak.json.error, new RegExp(evidence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    const ok = await child({ title: "Repo - việc tốt", accept: { doneWhen: ["chạy được"], check: ["good"] } });
    const bad = await child({ title: "Repo - việc lỗi", accept: { doneWhen: ["chạy được"], check: ["planted"] } });
    opened.push(ok.json.sessionId, bad.json.sessionId);
    // the stand-ins never show a busy footer: pretend their quiet period has passed
    const board = conductor.list()[0];
    for (let round = 0; round < 3; round++) {
      for (const i of Object.values(board.items)) i.roundAt_ms = 0;
      for (let t = 0; t < 3; t++) await conductor.tick();
      await conductor.idle();
    }
    await conductor.tick();
    await conductor.tick();
    assert.ok(existsSync(path.join(repo, "ran-good")));
    assert.equal(board.items[ok.json.sessionId].status, "passed");
    assert.equal(board.items[bad.json.sessionId].status, "needs_huy");
    assert.equal(board.state, "ready");
    assert.match(board.report!, /planted đỏ/);
    const screen = (await (await fetch(`${base}/api/terminal/${head}/screen?history=200`)).json()) as any;
    assert.match(screen.screen.replace(/\n/g, ""), /đã đóng gói báo cáo/);
    assert.equal((await post(`/api/conductor/${head}/decision`, { accept: true })).status, 403);
    assert.equal((await post(`/api/conductor/${head}/decision`, { accept: false, note: "agent tự trả" })).status, 403);
    assert.equal((await post(`/api/conductor/${head}/decision`, { accept: true }, { origin: "https://evil.example" })).status, 403);
    assert.equal(board.state, "ready");
    assert.equal((await post(`/api/conductor/${head}/decision`, { accept: true }, { origin: base })).status, 409);
    assert.equal((await post(`/api/conductor/${head}/decision`, { action: "skip" })).status, 403);
    assert.equal((await post(`/api/conductor/${head}/decision`, { action: "skip" }, { origin: "https://elsewhere.example" })).status, 403);
    assert.equal((await post(`/api/conductor/${head}/decision`, { action: "skip" }, { origin: base })).status, 200);
    assert.equal(((await (await fetch(`${base}/api/conductor`)).json()) as any).boards[0].state, "skipped");
    assert.equal((await post(`/api/conductor/${head}/decision`, { action: "skip" }, { origin: base })).status, 409);
    for (let t = 0; t < 4; t++) await conductor.tick();
    const mail = await (await fetch(`${base}/api/mailbox/outside`)).json() as any;
    assert.equal(mail.messages.length, 0);

  } finally {
    for (const id of opened) if (id) await fetch(`${base}/api/sessions/${id}`, { method: "DELETE" });
    server.close();
  }
});

test("decision destinations follow handoffs and reject transfer cycles", async () => {
  const { decisionDestination } = await import("../src/conductorHost.ts");
  const move = (to: string) => ({ to, at: 1 });
  assert.equal(decisionDestination("old", { old: move("new"), new: move("latest") }), "latest");
  assert.equal(decisionDestination("old", { old: move("new"), new: move("old") }), undefined);
  assert.equal(decisionDestination("self", { self: move("self") }), undefined);
});

test("API: a child opened with a new worktree is held to the folder it will get, at open", async () => {
  const fakeBin = path.join(tmp, "bin");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(path.join(fakeBin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  process.env.PATH = `${fakeBin}:${process.env.PATH ?? ""}`;
  // outside /tmp, so the folder rule (not the /tmp rule) is what turns the evidence away
  mkdirSync(path.join(os.homedir(), ".cache"), { recursive: true }); // a fresh HOME has none
  const outside = mkdtempSync(path.join(os.homedir(), ".cache", "baton-wt-test-"));
  const repo = path.join(outside, "WtRepo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
  git("add", "package.json");
  git("-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", "gốc");
  // a folder of the checkout the base does not have: the session gets the worktree's top
  mkdirSync(path.join(repo, "moi"));
  const conductor = newConductor();
  const server = createServer({ conductor }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const opened: string[] = [];
  try {
    const head = (await post("/api/sessions", { role: "head", openedBy: { agent: "Claude desktop", sessionId: "outside" }, agent: "antigravity", cwd: repo })).json.sessionId as string;
    opened.push(head);
    const child = (evidence: string) => post("/api/sessions", { agent: "antigravity", cwd: repo, worktree: "viec-wt", openedBy: { agent: "head", sessionId: head }, accept: { doneWhen: ["x"], evidence: [evidence] } });
    for (const evidence of [path.join(outside, "Other", "proof.md"), path.join(repo, "proof.md"), `${repo}.worktrees/khac/proof.md`]) {
      const r = await child(evidence);
      assert.equal(r.status, 400, evidence);
      assert.match(r.json.error, /ngoài thư mục làm việc/);
    }
    const ok = await child(`${repo}.worktrees/viec-wt/proof.md`);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    opened.push(ok.json.sessionId);
    assert.equal(ok.json.cwd, `${repo}.worktrees/viec-wt`);
    // the repo's checks are read from the folder that exists, not the worktree to come
    const checked = await post("/api/sessions", { agent: "antigravity", cwd: repo, worktree: "viec-check", openedBy: { agent: "head", sessionId: head }, accept: { doneWhen: ["x"], check: ["test"] } });
    assert.equal(checked.status, 200, JSON.stringify(checked.json));
    opened.push(checked.json.sessionId);
    const sub = await post("/api/sessions", { agent: "antigravity", cwd: path.join(repo, "moi"), worktree: "viec-moi", openedBy: { agent: "head", sessionId: head }, accept: { doneWhen: ["x"], evidence: [`${repo}.worktrees/viec-moi/proof.md`] } });
    assert.equal(sub.status, 200, JSON.stringify(sub.json));
    opened.push(sub.json.sessionId);
    assert.equal(sub.json.cwd, `${repo}.worktrees/viec-moi`);
  } finally {
    for (const id of opened) await fetch(`${base}/api/sessions/${id}`, { method: "DELETE" });
    server.close();
    rmSync(outside, { recursive: true, force: true });
  }
});
