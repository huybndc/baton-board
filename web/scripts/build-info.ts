// Writes build-info.json into Baton's home after `vite build` (called by baton-live.sh update).
// Core serves it at /api/build-info, behind the remote login; dist/ is public on the tailnet.
// Usage: node scripts/build-info.ts [core dir]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { entryScript } from "../src/lib/appVersion.ts";
import { isBuildAgent, parseLog, type BuildCommit, type BuildInfo } from "../src/lib/buildInfo.ts";

const web = path.resolve(import.meta.dirname, "..");
const [coreDir = path.resolve(web, "../core")] = process.argv.slice(2);
const { env } = process;
const home = env.BATON_HOME ?? path.join(os.homedir(), ".mulmoterminal");
const out = path.join(home, "build-info.json");

const git = (cwd: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};

let prev: Partial<BuildInfo> = {};
try {
  prev = JSON.parse(readFileSync(out, "utf8"));
} catch {
  // first build, or the old one had no info
}

const FORMAT = "--format=%H%x1f%s%x1f%ct%x1f%B%x1e";
function since(repo: BuildCommit["repo"], cwd: string): { head: string | null; commits: BuildCommit[]; dirty: boolean } {
  const head = git(cwd, ["rev-parse", "HEAD"])?.trim() ?? null;
  const from = prev.heads?.[repo];
  const range = from && git(cwd, ["merge-base", "--is-ancestor", from, "HEAD"]) !== null ? [`${from}..HEAD`] : ["-n", "3"];
  const commits = parseLog(git(cwd, ["log", "--no-merges", FORMAT, ...range, "--", "."]) ?? "", repo);
  const status = git(cwd, ["status", "--porcelain", "--", "."]) ?? "";
  const dirty = status.split("\n").some((l) => l.trim() && !l.slice(3).startsWith(".claude/"));
  return { head, commits, dirty };
}

const w = since("web", web);
const c = since("core", coreDir);
const agent = process.env.MULMOTERMINAL_SESSION_AGENT;
const info: BuildInfo = {
  entry: entryScript(readFileSync(path.join(web, "dist/index.html"), "utf8")),
  builtAt: new Date().toISOString(),
  sessionId: process.env.BATON_SESSION_ID || null,
  agent: isBuildAgent(agent) ? agent : null,
  commits: [...w.commits, ...c.commits].sort((a, b) => b.at - a.at),
  dirty: w.dirty || c.dirty,
  heads: { web: w.head, core: c.head },
};
mkdirSync(home, { recursive: true });
writeFileSync(`${out}.tmp`, JSON.stringify(info, null, 2) + "\n");
renameSync(`${out}.tmp`, out);
console.log(`build-info: ${info.commits.length} commit, ${info.agent ?? "terminal"}${info.dirty ? ", kèm phần chưa commit" : ""}`);
