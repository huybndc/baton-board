import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-jobs-"));
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = `baton-jobs-test-${process.pid}`;

const { trustAgyWorktree } = await import("../src/trust.ts");
const { parsePrintOutput, startJob, stopJob, getJob, recentJobs } = await import("../src/jobs.ts");
const { agentArgv, claudeMcpConfig } = await import("../src/agents.ts");

test("trust: only worktrees of an already-trusted repo, never a broken file", () => {
  const f = path.join(tmp, "agy-settings.json");
  writeFileSync(f, JSON.stringify({ trustedWorkspaces: ["/p/repo"], other: 1 }));
  assert.equal(trustAgyWorktree("/p/repo", "/p/repo.worktrees/a", f), true);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), { trustedWorkspaces: ["/p/repo", "/p/repo.worktrees/a"], other: 1 });
  assert.equal(trustAgyWorktree("/p/untrusted", "/p/untrusted.worktrees/b", f), false);
  assert.equal(JSON.parse(readFileSync(f, "utf8")).trustedWorkspaces.length, 2);
  writeFileSync(f, "{broken");
  assert.equal(trustAgyWorktree("/p/repo", "/p/repo.worktrees/c", f), false);
  assert.equal(readFileSync(f, "utf8"), "{broken");
  assert.equal(trustAgyWorktree("/p/repo", "/x", path.join(tmp, "missing.json")), false);
});

test("print output: agy and claude shapes", () => {
  const agy = parsePrintOutput('{"response":"OK\\n","usage":{"input_tokens":12718,"output_tokens":36,"thinking_tokens":34,"cache_read_tokens":5}}');
  assert.deepEqual(agy, { result: "OK\n", usage: { input: 12718, output: 36, thinking: 34, cache_read: 5, total: 12788 } });
  const cl = parsePrintOutput('noise\n{"type":"result","result":"done","usage":{"input_tokens":3,"output_tokens":40,"cache_read_input_tokens":900}}');
  assert.equal(cl?.result, "done");
  assert.equal(cl?.usage?.total, 43);
  assert.equal(parsePrintOutput("no json"), null);
});

test("mcp: only named servers from the user's config, strict", () => {
  const cfg = path.join(tmp, "claude.json");
  writeFileSync(cfg, JSON.stringify({ mcpServers: { "prompting-studio": { command: "node" }, other: { command: "x" } } }));
  assert.deepEqual(JSON.parse(claudeMcpConfig(["prompting-studio", "missing"], cfg)), { mcpServers: { "prompting-studio": { command: "node" } } });
  const bare = agentArgv("claude", "11111111-1111-4111-8111-111111111111", "hi", []);
  assert.ok(bare.includes("--strict-mcp-config"));
  assert.ok(bare.includes('--mcp-config={"mcpServers":{}}'), "= form: a separate value would swallow the prompt");
  assert.equal(bare.at(-1), "hi");
  assert.ok(!agentArgv("claude", "11111111-1111-4111-8111-111111111111", "hi").includes("--strict-mcp-config"));
});

test("one-shot job runs print mode, records usage", async () => {
  const bin = path.join(tmp, "bin");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "agy"), '#!/bin/sh\necho \'{"response":"3 risks","usage":{"input_tokens":100,"output_tokens":20,"thinking_tokens":5}}\'\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const r = startJob("antigravity", tmp, "review", undefined, true);
  assert.ok(r.ok);
  for (let i = 0; i < 50 && getJob(r.job.id)?.status === "running"; i++) await new Promise((res) => setTimeout(res, 50));
  const j = getJob(r.job.id);
  assert.equal(j?.status, "done");
  assert.equal(j?.result, "3 risks");
  assert.equal(j?.usage?.total, 125);
  const raw = JSON.parse(readFileSync(path.join(tmp, "conductor/review-process.jsonl"), "utf8").trim());
  assert.equal(raw.jobId, j?.id);
  assert.match(raw.stdout, /3 risks/);
  assert.equal(raw.stderr, "");
  assert.equal(recentJobs()[0].id, r.job.id);
  const bad = startJob("codex", tmp, "x");
  assert.equal(bad.ok, false);
});

test("copilot and codex have a read-only print mode only", async () => {
  const { printArgv } = await import("../src/jobs.ts");
  assert.equal(printArgv("copilot", "p"), null);
  assert.equal(printArgv("codex", "p"), null);
  const cop = printArgv("copilot", "p", undefined, true)!;
  assert.deepEqual(cop.slice(0, 5), ["copilot", "-p", "p", "--output-format", "json"]);
  assert.ok(cop.includes("--no-ask-user"));
  assert.equal(cop[cop.indexOf("--deny-tool") + 1], "write");
  const tools = cop.slice(cop.indexOf("--available-tools") + 1, cop.indexOf("--available-tools") + 4);
  assert.deepEqual(tools, ["view", "grep", "glob"]);
  assert.ok(cop.includes("--disable-builtin-mcps"));
  assert.ok(!cop.some((a) => /allow-all|yolo/.test(a)));
  assert.match(cop[cop.indexOf("--model") + 1], /^[a-z]+(-[a-z0-9.]+)+$/);
  const cdx = printArgv("codex", "p", undefined, true)!;
  assert.deepEqual([cdx[0], cdx[1]], ["codex", "exec"]);
  assert.equal(cdx[cdx.indexOf("--sandbox") + 1], "read-only");
  assert.ok(cdx.includes("--json"));
  assert.ok(cdx.includes("--ignore-user-config"));
  assert.equal(cdx.at(-1), "p");
  assert.ok(!cdx.some((a) => /bypass|approve-for-me|danger/.test(a)));
});

test("print output: copilot and codex JSONL", () => {
  const cop = [
    '{"type":"session.start","data":{}}',
    '{"type":"assistant.message","data":{"content":"","outputTokens":100}}',
    '{"type":"assistant.message","data":{"content":"{\\"pass\\":true}","outputTokens":40}}',
    '{"type":"result","exitCode":0,"usage":{"premiumRequests":1}}',
  ].join("\n");
  assert.deepEqual(parsePrintOutput(cop), { result: '{"pass":true}', usage: { input: 0, output: 140, thinking: 0, cache_read: 0, total: 140 } });
  const cdx = [
    '{"type":"thread.started","thread_id":"t"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"command_execution","aggregated_output":"x"}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"done"}}',
    '{"type":"turn.completed","usage":{"input_tokens":600,"cached_input_tokens":400,"output_tokens":77,"reasoning_output_tokens":3}}',
  ].join("\n");
  assert.deepEqual(parsePrintOutput(cdx), { result: "done", usage: { input: 600, output: 77, thinking: 3, cache_read: 400, total: 680 } });
  assert.equal(parsePrintOutput('{"type":"result","exitCode":0}'), null);
});

test("a job that answers with an out-of-quota error blocks that login until the reset it names", async () => {
  const { mkdirSync } = await import("node:fs");
  const { agentStatus } = await import("../src/policy.ts");
  const bin = path.join(tmp, "bin-quota");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "agy"), '#!/bin/sh\necho \'{"status":"ERROR","response":"","error":"Individual quota reached. Resets in 37h59m28s."}\'\necho "error: Individual quota reached. Resets in 37h59m28s." >&2\nexit 3\n', { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    const before = Date.now();
    const r = startJob("antigravity", tmp, "review", undefined, true);
    assert.ok(r.ok);
    for (let i = 0; i < 50 && getJob(r.job.id)?.status === "running"; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(getJob(r.job.id)?.status, "failed");
    const v = agentStatus("antigravity").verdict;
    assert.equal(v.ok, false);
    assert.equal(!v.ok && v.code, "quota-hit");
    const reset = !v.ok ? (v.resetsAt_sec ?? 0) * 1000 : 0;
    assert.ok(Math.abs(reset - (before + (37 * 3600 + 59 * 60 + 28) * 1000)) < 60_000, String(reset));
  } finally {
    process.env.PATH = PATH;
  }
});

test("stopping a job also stops what its CLI started", async () => {
  const { mkdirSync, existsSync } = await import("node:fs");
  const bin = path.join(tmp, "bin-stop");
  mkdirSync(bin, { recursive: true });
  const pids = path.join(tmp, "stop-pids");
  writeFileSync(path.join(bin, "agy"), `#!/bin/sh\nsleep 300 >/dev/null 2>&1 &\necho $! > ${pids}\nexec sleep 300\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    const r = startJob("antigravity", tmp, "review", undefined, true);
    assert.ok(r.ok);
    for (let i = 0; i < 50 && !existsSync(pids); i++) await new Promise((res) => setTimeout(res, 50));
    const bg = Number(readFileSync(pids, "utf8").trim());
    assert.ok(bg > 0);
    stopJob(r.job.id);
    for (let i = 0; i < 50 && getJob(r.job.id)?.status === "running"; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(getJob(r.job.id)?.status, "failed");
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(bg, 0); await new Promise((res) => setTimeout(res, 50)); } catch { alive = false; }
    }
    assert.equal(alive, false, "the background process outlived the stop");
  } finally {
    process.env.PATH = PATH;
  }
});

test("a finished answer that explains a quota error does not block the login", async () => {
  const { mkdirSync } = await import("node:fs");
  const { readQuotaHits } = await import("../src/quotaHits.ts");
  const bin = path.join(tmp, "bin-explain");
  mkdirSync(bin, { recursive: true });
  const answer = `Khi CLI in "Individual quota reached. Resets in 2h" thì ${"core đọc giờ hồi và chặn tài khoản. ".repeat(20)}`;
  writeFileSync(path.join(bin, "agy"), `#!/bin/sh\necho '${JSON.stringify({ response: answer })}'\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  // a home with no earlier hit, so a new one would show
  process.env.BATON_HOME = mkdtempSync(path.join(tmp, "home-"));
  try {
    const r = startJob("antigravity", tmp, "explain", undefined, true);
    assert.ok(r.ok);
    for (let i = 0; i < 50 && getJob(r.job.id)?.status === "running"; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(getJob(r.job.id)?.status, "done");
    assert.deepEqual(readQuotaHits(), {});
  } finally {
    process.env.PATH = PATH;
    process.env.BATON_HOME = tmp;
  }
});
