import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "./agents.ts";

/** Where the core keeps its own state. The policy file and quota cache stay readable by the old backend. */
export const batonHome = (): string => process.env.BATON_HOME ?? path.join(os.homedir(), ".mulmoterminal");

export const policyFile = (): string => path.join(batonHome(), "baton-policy.json");
export const rateLimitFile = (): string => path.join(batonHome(), "rate-limits.json");
export const sessionsFile = (): string => path.join(batonHome(), "baton-core-sessions.json");
export const sessionOrderFile = (): string => path.join(batonHome(), "baton-session-order.json");
export const acpAgentsFile = (): string => path.join(batonHome(), "acp-agents.json");

/** Antigravity's CLI folder (conversations, settings): inside `home` for an account. */
export const agyCliDir = (home: string | null = null): string => path.join(home ?? defaultHome("antigravity"), "antigravity-cli");

/** The folder an agent's own login lives in, as this process sees it. */
export function defaultHome(agent: Agent): string {
  if (agent === "claude") return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  if (agent === "codex") return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(os.homedir(), agent === "antigravity" ? ".gemini" : ".copilot");
}

/** Claude Code's transcript folder for a working directory: every non-alphanumeric becomes `-`.
 *  `home`: an account's login folder; null for Claude's own. */
export const claudeProjectDir = (cwd: string, home: string | null = null): string => {
  const base = home ?? defaultHome("claude");
  // Claude names the folder after its real cwd: on macOS /var/... is /private/var/..., so resolve links.
  let real = path.resolve(cwd);
  try {
    real = realpathSync(real);
  } catch {
    // a cwd that no longer exists keeps its given path
  }
  return path.join(base, "projects", real.replace(/[^A-Za-z0-9]/g, "-"));
};
