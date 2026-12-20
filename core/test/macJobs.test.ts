import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-mac-"));
process.env.BATON_HOME = tmp;

const m = await import("../src/macJobs.ts");
const cfg = { host: "mac", maxJobs: 2, repos: {} };
const home = os.homedir();

test("mac dir: projects and work map to ~/work; worktrees to their repo", () => {
  assert.equal(m.macDirFor(`${home}/projects/Prompting`, cfg), "~/work/Prompting");
  assert.equal(m.macDirFor(`${home}/projects/work/alpha_app`, cfg), "~/work/alpha_app");
  assert.equal(m.macDirFor(`${home}/projects/baton_old/core.worktrees/x`, cfg), "~/work/baton_old/core");
  assert.equal(m.macDirFor("/etc", cfg), null);
  assert.equal(m.macDirFor("/w/repo/sub", { ...cfg, repos: { "/w/repo": "/Volumes/x/repo" } }), "/Volumes/x/repo/sub");
});

test("config: maxJobs never above 2, bad host falls back", () => {
  const f = path.join(tmp, "baton-mac.json");
  writeFileSync(f, JSON.stringify({ host: "bad host;rm", maxJobs: 9 }));
  assert.deepEqual(m.loadMacConfig(f), { host: "mac", maxJobs: 2, repos: {} });
  assert.equal(m.loadMacConfig(path.join(tmp, "none.json")).maxJobs, 2);
});

test("argv: read jobs plan only, edit jobs edit; codex/copilot have none", () => {
  assert.deepEqual(m.macArgv("antigravity", "read")?.slice(-2), ["--mode", "plan"]);
  assert.ok(!m.macArgv("antigravity", "read")?.includes("--dangerously-skip-permissions"));
  assert.ok(m.macArgv("claude", "read")?.includes("plan"));
  assert.ok(m.macArgv("claude", "edit")?.includes("auto"));
  assert.equal(m.macArgv("codex", "read"), null);
});

test("requests: heavy work, bad branch, unknown repo are refused before ssh", () => {
  let calls = 0;
  m.setSshRunner(() => (calls++, { code: 0, stdout: "started", stderr: "" }));
  const base = { agent: "antigravity" as const, cwd: `${home}/projects/Prompting`, prompt: "review src/lib", kind: "read" as const, branch: null };
  assert.equal((m.startMacJob({ ...base, prompt: "run npm run build then fix" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, prompt: "start docker compose" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, kind: "edit" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, kind: "edit", branch: "main" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, branch: "mac/x" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, cwd: "/etc" }, cfg) as { status: number }).status, 400);
  assert.equal((m.startMacJob({ ...base, agent: "codex" }, cfg) as { status: number }).status, 400);
  assert.equal(calls, 0);
  const ok = m.startMacJob(base, cfg);
  assert.ok(ok.ok);
  assert.equal(calls, 1);
  assert.equal(m.recentMacJobs()[0].id, ok.ok ? ok.job.id : "");
});

test("mac answers: full (75), missing repo (66), branch taken (73), ssh down", () => {
  const base = { agent: "antigravity" as const, cwd: `${home}/projects/Prompting`, prompt: "x", kind: "edit" as const, branch: "mac/a" };
  for (const [code, status] of [[75, 409], [66, 400], [73, 409], [255, 502]] as const) {
    m.setSshRunner(() => ({ code, stdout: "", stderr: "e" }));
    assert.equal((m.startMacJob(base, cfg) as { status: number }).status, status, String(code));
  }
});

test("start script is valid bash, quotes the prompt, never touches other tmux servers", () => {
  const job = { id: "11111111-2222-3333-4444-555555555555", agent: "antigravity" as const, kind: "edit" as const, cwd: "/w", macDir: "~/work/It's", branch: "mac/fix-1", prompt: "say $(rm -rf ~) 'hi'", startedAt_ms: 0 };
  const s = m.startScript(job, 2);
  assert.equal(spawnSync("bash", ["-n"], { input: s }).status, 0);
  assert.ok(!s.includes("rm -rf"), "prompt only travels base64-encoded");
  assert.ok(!/kill-(server|session)/.test(s));
  assert.ok(s.split("\n").filter((l) => l.includes("tmux")).every((l) => l.includes(`-L ${m.MAC_SOCKET}`)));
  assert.match(s, /worktree add -q -b 'mac\/fix-1'/);
  const run = m.runScript(job.id, "agy -p x");
  assert.equal(spawnSync("bash", ["-n"], { input: run }).status, 0);
});

test("start script runs: job files, prompt with the Mac rules, run.sh, capped by running jobs", () => {
  const fakeHome = mkdtempSync(path.join(tmp, "home-"));
  const repo = path.join(fakeHome, "work", "R");
  spawnSync("git", ["init", "-q", repo]);
  spawnSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"]);
  const bin = path.join(fakeHome, "bin");
  spawnSync("mkdir", ["-p", bin]);
  writeFileSync(path.join(bin, "tmux"), `#!/bin/sh\necho "$@" >> "${fakeHome}/tmux.log"\n[ "$3" = ls ] && echo "${"${FAKE_JOBS:-}"}" | tr ' ' '\\n'\nexit 0\n`, { mode: 0o755 });
  const job = { id: "aaaaaaaa-2222-3333-4444-555555555555", agent: "antigravity" as const, kind: "read" as const, cwd: "/w", macDir: "~/work/R", branch: null, prompt: "hello", startedAt_ms: 0 };
  const env = { ...process.env, HOME: fakeHome, PATH: `${bin}:${process.env.PATH}` };
  const r = spawnSync("bash", ["-s"], { input: m.startScript(job, 2), env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const J = path.join(fakeHome, ".baton-mac", "jobs", job.id);
  const read = (f: string): string => spawnSync("cat", [path.join(J, f)], { encoding: "utf8" }).stdout;
  assert.match(read("prompt.txt"), /^You run on a small remote host[\s\S]*\n\nhello$/);
  assert.equal(read("workdir"), repo);
  assert.match(read("run.sh"), /'--mode' 'plan'/);
  const full = spawnSync("bash", ["-s"], { input: m.startScript(job, 2), env: { ...env, FAKE_JOBS: "job-1 job-2" }, encoding: "utf8" });
  assert.equal(full.status, 75);
});

test("status: running, done with usage, failed, missing", () => {
  const job = { id: "j", agent: "antigravity" as const, kind: "read" as const, cwd: "/w", macDir: "~/R", branch: null, prompt: "p", startedAt_ms: 0 };
  assert.equal(m.parseStatus(job, "@@exit \n@@where main abc\n@@err\n\n@@out\n").status, "running");
  const done = m.parseStatus(job, '@@exit 0\n@@where main abc\n@@err\n\n@@out\n{"response":"OK","usage":{"input_tokens":3,"output_tokens":2}}');
  assert.equal(done.status, "done");
  assert.equal(done.result, "OK");
  assert.equal(done.usage?.total, 5);
  assert.equal(done.where, "main abc");
  const bad = m.parseStatus(job, "@@exit 1\n@@where \n@@err\nnot logged in\n@@out\n");
  assert.equal(bad.status, "failed");
  assert.match(bad.error ?? "", /not logged in/);
  assert.equal(m.parseStatus(job, "@@missing").status, "unknown");
});
