// One-shot jobs: a short task run with the CLI's print mode (`agy -p`, `claude -p`) instead of an
// interactive session. Measured on 2026-11-27: the same short task cost 26% more tokens in an
// interactive session (one extra generation). A job keeps what Baton adds — quota check, a log
// line with the tokens it used — at the cost of a direct call.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { defaultLogin, loginArgs, loginEnv, type Login } from "./accounts.ts";
import { agentPath, resolveBin, type Agent } from "./agents.ts";
import { batonHome } from "./paths.ts";
import { recordQuotaHit } from "./quotaHits.ts";
import { isQuotaAnswer, isQuotaText, parseQuotaResetSec } from "./screen.ts";

export const jobsFile = (): string => path.join(batonHome(), "baton-core-jobs.jsonl");

export interface Usage {
  input: number;
  output: number;
  thinking: number;
  cache_read: number;
  total: number;
}

export interface Job {
  id: string;
  agent: Agent;
  /** the account it ran on; null for the agent's own login */
  accountId: string | null;
  cwd: string;
  prompt: string;
  status: "running" | "done" | "failed";
  startedAt_ms: number;
  endedAt_ms: number | null;
  result: string | null;
  usage: Usage | null;
  error: string | null;
}

const running = new Map<string, Job>();
const children = new Map<string, ChildProcess>();
/** Huy 2026-12-01: MAI Code 2 at high effort for reviews in Copilot, about 8x cheaper than Opus per token. */
export const COPILOT_REVIEW_MODEL = "mai-code-2";
const TIMEOUT_MS = 20 * 60_000;
const RESULT_MAX = 50_000;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** argv for print mode; only the agents whose print mode reports usage as JSON.
 *  Read-only agy keeps plan mode (no file edits) but auto-approves commands: headless plan mode denied every
 *  command, so 26/26 conductor reviews came back empty (danh-gia-cong-cu 2026-12-09). Tested: cat runs, no file is written. */
export function printArgv(agent: Agent, prompt: string, login: Login = defaultLogin(agent), readOnly = false): string[] | null {
  // Copilot and Codex only judge here. Copilot gets the file-reading tools and nothing else (no shell,
  // no MCP servers, whatever was allowed before); Codex runs shell in its read-only sandbox and loads
  // no user config, so no MCP server set up there runs outside it.
  if (agent === "copilot") return readOnly ? ["copilot", "-p", prompt, "--output-format", "json", "--model", COPILOT_REVIEW_MODEL, "--reasoning-effort", "high", "--available-tools", "view", "grep", "glob", "--deny-tool", "write", "--deny-tool", "shell", "--disable-builtin-mcps", "--no-ask-user", "--no-custom-instructions", "--no-auto-update"] : null;
  if (agent === "codex") return readOnly ? ["codex", "exec", "--json", "--sandbox", "read-only", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", prompt] : null;
  if (agent === "antigravity") return ["agy", ...loginArgs(login), "-p", prompt, "--output-format", "json", ...(readOnly ? ["--mode", "plan", "--dangerously-skip-permissions"] : ["--dangerously-skip-permissions"])];
  if (agent === "claude") return ["claude", "-p", prompt, "--output-format", "json", "--permission-mode", readOnly ? "plan" : "auto", "--strict-mcp-config"];
  return null;
}

/** Copilot (`assistant.message` events) and Codex (`agent_message` items) print JSONL event streams. */
function parseEvents(stdout: string): { result: string; usage: Usage | null } | null {
  let result: string | null = null;
  let usage: Usage | null = null;
  let output = 0;
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    if (!isRecord(o)) continue;
    const data = isRecord(o.data) ? o.data : {};
    const item = isRecord(o.item) ? o.item : {};
    if (o.type === "assistant.message") {
      output += num(data.outputTokens);
      if (typeof data.content === "string" && data.content.trim()) result = data.content;
    } else if (o.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") {
      result = item.text;
    } else if (o.type === "turn.completed" && isRecord(o.usage)) {
      const u = o.usage;
      const input = num(u.input_tokens), out = num(u.output_tokens), thinking = num(u.reasoning_output_tokens);
      usage = { input, output: out, thinking, cache_read: num(u.cached_input_tokens), total: input + out + thinking };
    }
  }
  if (result === null) return null;
  return { result, usage: usage ?? (output ? { input: 0, output, thinking: 0, cache_read: 0, total: output } : null) };
}

/** The answer and token usage out of print-mode output: agy and claude print one JSON line. */
export function parsePrintOutput(stdout: string): { result: string; usage: Usage | null } | null {
  const events = parseEvents(stdout);
  if (events) return events;
  const line = stdout.trim().split("\n").reverse().find((l) => l.trim().startsWith("{"));
  if (!line) return null;
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(o)) return null;
  if (typeof o.response !== "string" && typeof o.result !== "string") return null;
  const result = typeof o.response === "string" ? o.response : String(o.result);
  const u = isRecord(o.usage) ? o.usage : null;
  if (!u) return { result, usage: null };
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  const thinking = num(u.thinking_tokens);
  const cache_read = num(u.cache_read_tokens ?? u.cache_read_input_tokens);
  return { result, usage: { input, output, thinking, cache_read, total: input + output + thinking } };
}

function record(job: Job): void {
  mkdirSync(path.dirname(jobsFile()), { recursive: true });
  const { result, ...rest } = job;
  appendFileSync(jobsFile(), `${JSON.stringify({ ...rest, prompt: job.prompt.slice(0, 300), result: result?.slice(0, 2000) ?? null })}\n`);
}

export function startJob(agent: Agent, cwd: string, prompt: string, login: Login = defaultLogin(agent), readOnly = false): { ok: true; job: Job } | { ok: false; status: number; error: string } {
  const argv = printArgv(agent, prompt, login, readOnly);
  if (!argv) return { ok: false, status: 400, error: `${agent} has no one-shot mode in Baton (use a session)` };
  const PATH = agentPath();
  const bin = resolveBin(argv[0], PATH);
  if (!bin) return { ok: false, status: 400, error: `${argv[0]} is not installed (not found on PATH)` };
  const job: Job = { id: randomUUID(), agent, accountId: login.accountId, cwd, prompt, status: "running", startedAt_ms: Date.now(), endedAt_ms: null, result: null, usage: null, error: null };
  running.set(job.id, job);
  // Its own process group, so a stop reaches whatever the CLI started too.
  const child = spawn(bin, argv.slice(1), { cwd, env: { ...process.env, PATH, ...loginEnv(login) }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  children.set(job.id, child);
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (c: string) => (out = (out + c).slice(-RESULT_MAX * 2)));
  child.stderr.setEncoding("utf8").on("data", (c: string) => (err = (err + c).slice(-4000)));
  const timer = setTimeout(() => stopJob(job.id), TIMEOUT_MS);
  timer.unref();
  const finish = (code: number | null, spawnErr?: Error): void => {
    if (job.status !== "running") return;
    clearTimeout(timer);
    children.delete(job.id);
    // Keep the actual CLI envelope and stderr for read-only reviews, including empty
    // responses and hook failures that cannot be reconstructed from job.result.
    if (readOnly) {
      const dir = path.join(batonHome(), "conductor");
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, "review-process.jsonl"), JSON.stringify({ jobId: job.id, agent, code, stdout: out, stderr: err, at: Date.now() }) + "\n");
    }
    const parsed = parsePrintOutput(out);
    job.endedAt_ms = Date.now();
    job.result = parsed?.result.slice(0, RESULT_MAX) ?? null;
    job.usage = parsed?.usage ?? null;
    job.status = code === 0 && parsed ? "done" : "failed";
    if (job.status === "failed") job.error = spawnErr?.message ?? (err.trim().slice(-500) || `exited with code ${code}`);
    // A failed CLI says so in its own output; a finished answer counts only when it is nothing but the notice.
    const hit = job.status === "failed" ? isQuotaText(`${err}\n${out}`) && !/"pass"\s*:/.test(out) : isQuotaAnswer(job.result ?? "");
    const said = job.status === "failed" ? `${err}\n${out}` : (job.result ?? "");
    if (hit) recordQuotaHit(login.key, parseQuotaResetSec(said, job.endedAt_ms), `job ${job.id}`, job.endedAt_ms);
    record(job);
  };
  child.on("error", (e) => finish(null, e));
  child.on("close", (code) => finish(code));
  return { ok: true, job };
}

/** Stop a running job and everything it started: TERM, then KILL for what is left after 5 s. */
export function stopJob(id: string): void {
  const pid = children.get(id)?.pid;
  if (!pid) return;
  const signal = (sig: NodeJS.Signals): void => {
    try {
      process.kill(-pid, sig);
    } catch {
      // the group is gone
    }
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), 5000).unref();
}

/** Jobs still running in this process. */
export const runningJobs = (): Job[] => [...running.values()].filter((j) => j.status === "running");

export function getJob(id: string): Job | null {
  const live = running.get(id);
  if (live) return live;
  try {
    for (const line of readFileSync(jobsFile(), "utf8").trim().split("\n").reverse()) {
      const j = JSON.parse(line) as Job;
      if (j.id === id) return j;
    }
  } catch {
    // no log yet
  }
  return null;
}

export function recentJobs(limit = 20): Job[] {
  try {
    return readFileSync(jobsFile(), "utf8")
      .trim()
      .split("\n")
      .slice(-limit)
      .map((l) => JSON.parse(l) as Job)
      .reverse();
  } catch {
    return [];
  }
}
