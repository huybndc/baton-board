import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-subdir-")));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-subdir-test-${process.pid}`;

const { startSession, closeSession } = await import("../src/sessions.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("a worktree session opened in a subfolder works in that subfolder of the worktree", () => {
  const bin = path.join(tmp, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const repo = path.join(tmp, "Mono");
  mkdirSync(path.join(repo, "core"), { recursive: true });
  writeFileSync(path.join(repo, "core", "a.txt"), "a");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=/dev/null", ...a], { cwd: repo });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "a");
  const open = (cwd: string, task: string) => {
    const r = startSession({ agent: "antigravity", cwd, prompt: "", run: false, worktree: { task, base: "HEAD" }, openedBy: { agent: "test" } });
    assert.ok(r.ok, JSON.stringify(r));
    closeSession(r.sessionId);
    return r;
  };
  const sub = open(path.join(repo, "core"), "sub");
  assert.equal(sub.worktree!.path, `${repo}.worktrees/sub`);
  assert.equal(sub.cwd, path.join(sub.worktree!.path, "core"));
  assert.equal(open(repo, "top").cwd, `${repo}.worktrees/top`);
});
