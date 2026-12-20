// Light one-shot jobs on a remote host over SSH (a VM or dev environment): review, docs, a small
// fix, work that must go on while this machine sleeps. Baton reaches the host over `ssh <host>` and
// starts the job in a tmux server of its own there (`tmux -L baton-mac`), so a job keeps running and
// its result is read back later. Nothing runs on the host but the job: no server, no build.
//
// At most `maxJobs` jobs at a time, no heavy build / Docker / dev server, never stop the host's
// services. One branch, one machine: a read job changes nothing; an edit job gets a new
// `mac/<name>` branch in its own worktree on the host, which this machine only fetches.
//
// Optional settings, `~/.mulmoterminal/baton-mac.json`:
//   { "host": "mac", "maxJobs": 2, "repos": { "/home/dev/projects/Prompting": "~/work/Prompting" } }
// A repo not listed maps `~/projects/<path>` (and `~/projects/work/<path>`) to `~/work/<path>`.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGY_DEFAULT_MODEL, CLAUDE_DEFAULT_EFFORT, CLAUDE_DEFAULT_MODEL, CLAUDE_REVIEW_MODEL, type Agent } from "./agents.ts";
import { parsePrintOutput, type Usage } from "./jobs.ts";
import { batonHome } from "./paths.ts";

export type MacJobKind = "read" | "edit";

export interface MacJob {
  id: string;
  agent: Agent;
  kind: MacJobKind;
  /** the WSL repo it was asked for, and where it runs on the Mac */
  cwd: string;
  macDir: string;
  /** edit jobs: the new branch on the Mac */
  branch: string | null;
  prompt: string;
  startedAt_ms: number;
}

export interface MacJobState extends MacJob {
  status: "running" | "done" | "failed" | "unknown";
  result: string | null;
  usage: Usage | null;
  error: string | null;
}

export interface MacConfig {
  host: string;
  maxJobs: number;
  repos: Record<string, string>;
}

export const MAC_SOCKET = "baton-mac";
export const MAC_AGENTS: readonly Agent[] = ["antigravity", "claude"];
const BRANCH_RE = /^mac\/[a-z0-9][a-z0-9._-]{0,40}$/;
/** Work a small remote host must not take: run it locally. */
export const HEAVY_RE = /\b(docker|podman|playwright|e2e|npm (i|ci|install)\b|npm run (build|dev|start|e2e|test:e2e)|vite( build| dev|$)|next (build|dev)|cargo build|xcodebuild|tsc -b)/i;
/** What every Mac job is told first. */
export const MAC_PREAMBLE =
  "You run on a small remote host that also runs other services. Do not run builds, " +
  "Docker, dev servers, installs or e2e tests. Never stop or restart services or tmux servers. " +
  "Do not push, deploy or touch .env* files.";

export const macConfigFile = (): string => path.join(batonHome(), "baton-mac.json");
export const macJobsFile = (): string => path.join(batonHome(), "baton-mac-jobs.jsonl");

export function loadMacConfig(file = macConfigFile()): MacConfig {
  let raw: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) raw = v as Record<string, unknown>;
  } catch {
    // no file or a broken one: defaults
  }
  const host = typeof raw.host === "string" && /^[A-Za-z0-9._@-]+$/.test(raw.host) ? raw.host : "mac";
  const maxJobs = typeof raw.maxJobs === "number" && raw.maxJobs >= 1 ? Math.min(Math.floor(raw.maxJobs), 2) : 2;
  const repos: Record<string, string> = {};
  if (raw.repos && typeof raw.repos === "object") for (const [k, v] of Object.entries(raw.repos)) if (typeof v === "string") repos[path.resolve(k)] = v;
  return { host, maxJobs, repos };
}

/** The Mac folder for a WSL repo (or one of its worktrees), as `~/…`; null when there is none. */
export function macDirFor(cwd: string, cfg: MacConfig, home = os.homedir()): string | null {
  let dir = path.resolve(cwd);
  // A worktree `<repo>.worktrees/<name>` maps to its repo: the Mac has its own checkout.
  const wt = /^(.*)\.worktrees\/[^/]+(\/.*)?$/.exec(dir);
  if (wt) dir = wt[1] + (wt[2] ?? "");
  for (const [k, v] of Object.entries(cfg.repos)) if (dir === k || dir.startsWith(k + "/")) return v + dir.slice(k.length);
  const projects = path.join(home, "projects");
  for (const base of [path.join(projects, "work"), projects]) {
    if (dir.startsWith(base + "/")) return `~/work/${dir.slice(base.length + 1)}`;
  }
  return null;
}

/** argv of the agent's print mode for a Mac job. Read jobs plan only; edit jobs run in auto / allow all. */
export function macArgv(agent: Agent, kind: MacJobKind): string[] | null {
  if (agent === "antigravity") return ["agy", "-p", "PROMPT", "--model", AGY_DEFAULT_MODEL, "--output-format", "json", ...(kind === "read" ? ["--mode", "plan"] : ["--dangerously-skip-permissions"])];
  if (agent === "claude") return ["claude", "-p", "PROMPT", "--model", kind === "read" ? CLAUDE_REVIEW_MODEL : CLAUDE_DEFAULT_MODEL, "--effort", CLAUDE_DEFAULT_EFFORT, "--output-format", "json", "--permission-mode", kind === "read" ? "plan" : "auto", "--strict-mcp-config"];
  return null;
}

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
/** `~/x` → `"$HOME"/'x'`, anything else quoted. */
const qDir = (d: string): string => (d.startsWith("~/") ? `"$HOME"/${q(d.slice(2))}` : q(d));

/** The bash script that starts one job on the Mac. Exit 75: the Mac is full; 66: no such repo; 73: branch exists. */
export function startScript(job: MacJob, maxJobs: number): string {
  const argv = macArgv(job.agent, job.kind);
  if (!argv) throw new Error(`${job.agent} has no one-shot mode`);
  const cmd = argv.map((a) => (a === "PROMPT" ? `"$(cat "$J/prompt.txt")"` : q(a))).join(" ");
  const short = job.id.slice(0, 8);
  const lines = [
    "set -eu",
    'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    `R=${qDir(job.macDir)}`,
    '[ -d "$R/.git" ] || [ -f "$R/.git" ] || exit 66',
    `n=$(tmux -L ${MAC_SOCKET} ls -F '#S' 2>/dev/null | grep -c '^job-' || true)`,
    `[ "$n" -lt ${maxJobs} ] || exit 75`,
    `J="$HOME/.baton-mac/jobs/${job.id}"`,
    'mkdir -p "$J"',
    `printf %s ${q(b64(`${MAC_PREAMBLE}\n\n${job.prompt}`))} | base64 -d > "$J/prompt.txt"`,
    'W="$R"',
  ];
  if (job.branch) {
    const name = job.branch.slice(4).replace(/\//g, "-");
    lines.push(
      `git -C "$R" rev-parse -q --verify ${q(`refs/heads/${job.branch}`)} >/dev/null && exit 73`,
      `W="$R.worktrees/${name}"`,
      `git -C "$R" worktree add -q -b ${q(job.branch)} "$W" HEAD >/dev/null`,
    );
  }
  lines.push(
    `printf '%s\\n' "$(git -C "$W" rev-parse --abbrev-ref HEAD) $(git -C "$W" rev-parse --short HEAD)" > "$J/where.txt"`,
    'printf %s "$W" > "$J/workdir"',
    `printf %s ${q(b64(runScript(job.id, cmd)))} | base64 -d > "$J/run.sh"`,
    `tmux -L ${MAC_SOCKET} new-session -d -s job-${short} "bash '$J/run.sh'"`,
    "echo started",
  );
  return lines.join("\n") + "\n";
}

/** What tmux runs on the Mac: the agent in the job's folder, its output and exit code in files. */
export function runScript(id: string, cmd: string): string {
  return [
    'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    `J="$HOME/.baton-mac/jobs/${id}"`,
    'cd "$(cat "$J/workdir")" || { echo 1 > "$J/exit"; exit 1; }',
    `${cmd} < /dev/null > "$J/out.json" 2> "$J/err.txt"`,
    'echo $? > "$J/exit"',
  ].join("\n") + "\n";
}

/** The script that reads a job's state back: marker lines, then the output. */
export function statusScript(id: string): string {
  return [
    `J="$HOME/.baton-mac/jobs/${id}"`,
    '[ -d "$J" ] || { echo "@@missing"; exit 0; }',
    'echo "@@exit $(cat "$J/exit" 2>/dev/null)"',
    'echo "@@where $(cat "$J/where.txt" 2>/dev/null)"',
    'echo "@@err"; tail -c 1500 "$J/err.txt" 2>/dev/null; echo',
    'echo "@@out"; tail -c 200000 "$J/out.json" 2>/dev/null',
  ].join("\n") + "\n";
}

export function parseStatus(job: MacJob, text: string): MacJobState & { where: string | null } {
  const base = { ...job, result: null, usage: null, error: null, where: null };
  if (text.startsWith("@@missing")) return { ...base, status: "unknown", error: "no such job on the Mac" };
  const exit = /^@@exit (\d*)$/m.exec(text)?.[1] ?? "";
  const where = /^@@where (.*)$/m.exec(text)?.[1]?.trim() || null;
  const err = text.split("@@err\n")[1]?.split("\n@@out\n")[0]?.trim() ?? "";
  const out = text.split("\n@@out\n")[1] ?? "";
  if (exit === "") return { ...base, where, status: "running" };
  const parsed = parsePrintOutput(out);
  const ok = exit === "0" && parsed !== null;
  return { ...base, where, status: ok ? "done" : "failed", result: parsed?.result ?? null, usage: parsed?.usage ?? null, error: ok ? null : err.slice(-500) || `exited with code ${exit}` };
}

export type SshRunner = (host: string, script: string) => { code: number; stdout: string; stderr: string };

let runner: SshRunner = (host, script) => {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, "bash -s"], { input: script, encoding: "utf8", timeout: 30_000 });
  return { code: r.status ?? 255, stdout: r.stdout ?? "", stderr: r.stderr || (r.error?.message ?? "") };
};
/** Tests swap the ssh call. */
export const setSshRunner = (r: SshRunner): void => void (runner = r);

export interface MacRequest {
  agent: Agent;
  cwd: string;
  prompt: string;
  kind: MacJobKind;
  branch: string | null;
}

/** Check a request and start it on the Mac. Quota is checked by the caller (same as /api/jobs). */
export function startMacJob(req: MacRequest, cfg = loadMacConfig()): { ok: true; job: MacJob } | { ok: false; status: number; error: string } {
  if (!MAC_AGENTS.includes(req.agent)) return { ok: false, status: 400, error: `${req.agent} has no one-shot mode on the Mac (use ${MAC_AGENTS.join(" or ")})` };
  if (HEAVY_RE.test(req.prompt)) return { ok: false, status: 400, error: "heavy work (build, install, Docker, dev server, e2e) runs on Windows, not on the Mac" };
  if (req.kind === "edit" && (!req.branch || !BRANCH_RE.test(req.branch))) return { ok: false, status: 400, error: "an edit job needs a new branch named mac/<name> (one branch, one machine)" };
  if (req.kind === "read" && req.branch) return { ok: false, status: 400, error: "a read job takes no branch" };
  const macDir = macDirFor(req.cwd, cfg);
  if (!macDir) return { ok: false, status: 400, error: `no Mac checkout is known for ${req.cwd} (add it to ${macConfigFile()})` };
  const job: MacJob = { id: randomUUID(), agent: req.agent, kind: req.kind, cwd: req.cwd, macDir, branch: req.branch, prompt: req.prompt, startedAt_ms: Date.now() };
  const r = runner(cfg.host, startScript(job, cfg.maxJobs));
  if (r.code === 75) return { ok: false, status: 409, error: `the Mac already runs ${cfg.maxJobs} jobs; wait for one to finish` };
  if (r.code === 66) return { ok: false, status: 400, error: `${macDir} is not a git checkout on the Mac` };
  if (r.code === 73) return { ok: false, status: 409, error: `branch ${req.branch} already exists on the Mac` };
  if (r.code !== 0 || !r.stdout.includes("started")) return { ok: false, status: 502, error: `could not start the job on the Mac: ${r.stderr.trim().slice(-300) || `ssh exit ${r.code}`}` };
  mkdirSync(path.dirname(macJobsFile()), { recursive: true });
  appendFileSync(macJobsFile(), `${JSON.stringify({ ...job, prompt: job.prompt.slice(0, 300) })}\n`);
  return { ok: true, job };
}

export function recentMacJobs(limit = 20): MacJob[] {
  try {
    return readFileSync(macJobsFile(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as MacJob).reverse().slice(0, limit);
  } catch {
    return [];
  }
}

/** A job's state, read from the Mac now. */
export function macJobState(id: string, cfg = loadMacConfig()): (MacJobState & { where: string | null }) | null {
  const job = recentMacJobs(1000).find((j) => j.id === id);
  if (!job) return null;
  const r = runner(cfg.host, statusScript(job.id));
  if (r.code !== 0) return { ...job, status: "unknown", result: null, usage: null, error: `Mac not reachable: ${r.stderr.trim().slice(-200)}`, where: null };
  return parseStatus(job, r.stdout);
}
