// SessionEnd hook for Claude's native print CLI. Never emit output into the caller's pipeline.
import { spawnSync } from "node:child_process";
import os from "node:os";
import { agentPath, resolveBin } from "../src/agents.ts";
import { printUsageLimits, readCache, writeReading } from "../src/quota.ts";

function recordPrintUsage(cacheFile?: string): void {
  if (process.env.CLAUDE_CODE_ENTRYPOINT !== "sdk-cli" || process.env.BATON_CLAUDE_USAGE_PROBE || process.env.BATON_SESSION_ID) return;
  const bin = resolveBin("claude");
  if (!bin) return;
  const started = new Date();
  const result = spawnSync(bin, ["-p", "/usage", "--output-format", "json", "--no-session-persistence",
    "--tools", "", "--strict-mcp-config", "--setting-sources", "user"], {
    cwd: os.homedir(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    timeout: 6500, killSignal: "SIGKILL",
    env: { ...process.env, PATH: agentPath(), TZ: "UTC", LC_ALL: "C", BATON_CLAUDE_USAGE_PROBE: "1" },
  });
  if (result.status !== 0) return;
  const limits = printUsageLimits(JSON.parse(result.stdout), started);
  if (limits && (readCache(cacheFile).claude?.reportedAt_ms ?? 0) < started.getTime()) {
    writeReading("claude", limits, started.getTime(), cacheFile);
  }
}

try {
  recordPrintUsage(process.argv[2]);
} catch {
  // Unavailable usage, changed CLI output or an unwritable cache must not break a print session.
}
