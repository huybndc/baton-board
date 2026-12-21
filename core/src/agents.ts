// How each agent CLI is started. Deliberately bare: no hooks, no appended system prompt, no MCP
// tools injected, so a session costs the same tokens as running the CLI by hand. The prompt rides
// on argv, so there is no "wait until the CLI is ready, then type" step to get wrong.
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loginArgs, quotaFile, type Login } from "./accounts.ts";

/** PATH for agent panes: the core's own, plus where user-installed CLIs live on WSL and macOS, so
 *  a core started from a plain (non-login) shell still finds `agy`, `claude`, `codex`. */
export function agentPath(base = process.env.PATH ?? ""): string {
  const home = os.homedir();
  const extra = [path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin"), path.join(home, ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  // The user's CLI folders go before the first Windows folder (WSL `/mnt/<drive>/`): an inherited Windows
  // PATH can carry VS Code's `copilot-shim`, which would otherwise win and exit with 127 (2026-12-01).
  // Linux folders keep their order, so a test's fake agents placed first still win.
  const parts = base.split(":").filter(Boolean);
  const missing = extra.filter((d) => !parts.includes(d));
  const firstWin = parts.findIndex(isWindowsDir);
  if (firstWin < 0) return [...parts, ...missing].join(":");
  const before = parts.slice(0, firstWin);
  const moved = extra.filter((d) => parts.slice(firstWin).includes(d) && !before.includes(d));
  const after = parts.slice(firstWin).filter((d) => !moved.includes(d));
  return [...before, ...missing, ...moved, ...after].join(":");
}

function isWindowsDir(dir: string): boolean {
  return /^\/mnt\/[a-z]\//i.test(dir);
}

/** The executable's full path on `pathVar`, or null. */
export function resolveBin(bin: string, pathVar = agentPath()): string | null {
  for (const dir of pathVar.split(":")) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      if (!statSync(full).isFile()) continue;
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // not here
    }
  }
  return null;
}

export const AGENTS = ["claude", "antigravity", "codex", "copilot"] as const;
export type Agent = (typeof AGENTS)[number];
export const canReview = (agent: string, worker?: string): boolean => agent !== "codex" && agent !== worker;
export const isAgent = (v: unknown): v is Agent => AGENTS.some((a) => a === v);

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (v: unknown): v is Effort => EFFORTS.some((e) => e === v);

const STATUSLINE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "statusline.ts");

/** Claude's statusLine is the only source of its 5h/7d windows; the script prints nothing.
 *  `cacheFile`: where an account's readings go (the shared cache without it). */
export const claudeStatusLineSettings = (cacheFile: string | null = null): string => {
  const command = [process.execPath, STATUSLINE_SCRIPT, ...(cacheFile ? [cacheFile] : [])].map((p) => JSON.stringify(p)).join(" ");
  return JSON.stringify({ statusLine: { type: "command", command, padding: 0 } });
};

/** `--mcp-config` JSON holding only the named servers from the user's own Claude config, so a
 *  session loads just the MCP tools its task needs (each tool's schema costs context every turn). */
export function claudeMcpConfig(names: readonly string[], configFile = path.join(os.homedir(), ".claude.json")): string {
  let servers: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(readFileSync(configFile, "utf8")) as { mcpServers?: Record<string, unknown> };
    servers = raw.mcpServers ?? {};
  } catch {
    // no config: no servers
  }
  const picked = Object.fromEntries(names.filter((n) => n in servers).map((n) => [n, servers[n]]));
  return JSON.stringify({ mcpServers: picked });
}

/** `--mcp-config` takes several values, so the `=` form keeps it from swallowing the prompt after it.
 *  `mcp`: null keeps the CLI's own MCP setup; an array loads exactly those servers (Claude only).
 *  `login`: the account to run on; its folder travels as an argument here, or in loginEnv. */
export const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5";
export const CLAUDE_REVIEW_MODEL = "claude-sonnet-5-5";
export const CLAUDE_DEFAULT_EFFORT: Effort = "medium";
export const AGY_DEFAULT_MODEL = "gemini-4-neon-medium";
export const CODEX_DEFAULT_MODEL = "gpt-6.3-astra";
export const CODEX_DEFAULT_EFFORT: Effort = "high";
export const CODEX_DESIGN_MODEL = "gpt-6.3-astra";
export const COPILOT_DEFAULT_MODEL = "fusion";
export const COPILOT_DIALOG_DEFAULT_MODEL = "auto";

/** Copilot Fusion (`fusion` CLI alias / `auto` SDK id) uses `fusionTier` in settings.json and rejects `--reasoning-effort`. */
export const isCopilotFusionModel = (model?: string | null): boolean => model === "fusion" || model === "auto";

const BATON_CWD_RE = /(?:^|[\\/])(?:baton_old|Baton)(?:\.worktrees[\\/][^\\/]+)?(?:[\\/]|$)/i;
const DESIGN_TASK_RE = /(?:^|[^\p{L}\p{N}])(mockup|thiết kế|thiet ke|design|giao diện|giao dien|ui lab)(?=$|[^\p{L}\p{N}])/iu;

/** Codex runs gpt-6.3-astra (high) by default, design included (Huy 12/12). */
export function resolveCodexModelEffort(input: {
  cwd?: string | null;
  title?: string | null;
  prompt?: string | null;
  model?: string | null;
  effort?: Effort | null;
}): { model: string | null; effort: Effort | null } {
  const isBatonDesign =
    BATON_CWD_RE.test(input.cwd ?? "") &&
    (DESIGN_TASK_RE.test(input.title ?? "") || DESIGN_TASK_RE.test(input.prompt ?? ""));
  if (!isBatonDesign) return { model: input.model ?? null, effort: input.effort ?? null };
  return {
    model: input.model ?? CODEX_DESIGN_MODEL,
    effort: input.effort ?? "high",
  };
}

/** Resolve default model and effort for a Baton session (Huy 8/12):
 *  - Agy: Neon (medium)
 *  - Codex: Astra 6.3 (high) (Huy 12/12)
 *  - Claude: Opus (medium), Sonnet (medium) for review-only tasks
 *  - Copilot: Fusion (uses fusionTier=high in Copilot settings, no --reasoning-effort) */
export function resolveSessionModelEffort(
  agent: Agent,
  input: {
    cwd?: string | null;
    title?: string | null;
    prompt?: string | null;
    model?: string | null;
    effort?: Effort | null;
    review?: boolean;
  },
): { model: string | null; effort: Effort | null } {
  if (agent === "codex") return resolveCodexModelEffort(input);
  if (agent === "claude") {
    const customEndpoint = Boolean(process.env.ANTHROPIC_BASE_URL);
    return {
      model: input.model ?? (customEndpoint ? null : input.review ? CLAUDE_REVIEW_MODEL : CLAUDE_DEFAULT_MODEL),
      effort: input.effort ?? CLAUDE_DEFAULT_EFFORT,
    };
  }
  return { model: input.model ?? null, effort: input.effort ?? null };
}

export function agentArgv(
  agent: Agent,
  id: string,
  prompt: string,
  mcp: readonly string[] | null = null,
  login: Login | null = null,
  model: string | null = null,
  effort: Effort | null = null,
): string[] {
  const p = prompt.trim();
  switch (agent) {
    case "claude": {
      const mcpArgs = mcp === null ? [] : ["--strict-mcp-config", `--mcp-config=${claudeMcpConfig(mcp)}`];
      const cacheFile = login && login.home !== null ? quotaFile(login) : null;
      return ["claude", "--session-id", id, "--model", model || CLAUDE_DEFAULT_MODEL, "--effort", effort ?? CLAUDE_DEFAULT_EFFORT, "--permission-mode", "auto", "--settings", claudeStatusLineSettings(cacheFile), ...mcpArgs, ...(p ? [p] : [])];
    }
    case "antigravity":
      return ["agy", ...(login ? loginArgs(login) : []), "--model", model || AGY_DEFAULT_MODEL, "--dangerously-skip-permissions", ...(p ? ["--prompt-interactive", p] : [])];
    case "codex": {
      // --approve-for-me: an automatic reviewer answers approval prompts inside the workspace-write
      // sandbox, like Claude's auto mode (Huy 30/11: bare codex stopped for every command).
      const cm = ["-m", model || CODEX_DEFAULT_MODEL];
      const ce = ["-c", `model_reasoning_effort=${effort ?? CODEX_DEFAULT_EFFORT}`];
      return ["codex", "--approve-for-me", ...cm, ...ce, ...(p ? [p] : [])];
    }
    case "copilot": {
      const effectiveModel = model || COPILOT_DEFAULT_MODEL;
      const pe = effort && !isCopilotFusionModel(effectiveModel) ? ["--reasoning-effort", effort] : [];
      return ["copilot", "--allow-all", "--model", effectiveModel, ...pe, ...(p ? ["-i", p] : [])];
    }
  }
}

/** Resume the conversation recorded by the dialog driver, preserving its model and permission mode. */
export function dialogResumeArgv(login: Login, nativeId: string, mode: string, model?: string | null, effort?: Effort, mcp?: readonly string[] | null): string[] {
  const m = model ? ["--model", model] : [];
  switch (login.agent) {
    case "claude":
      return ["claude", "--resume", nativeId, "--permission-mode", mode, "--settings", claudeStatusLineSettings(login.home ? quotaFile(login) : null), ...m, ...(effort ? ["--effort", effort] : []), ...(mcp ? ["--strict-mcp-config", "--mcp-config=" + claudeMcpConfig(mcp)] : [])];
    case "codex":
      // --approve-for-me already selects workspace-write and rejects a second --sandbox.
      return ["codex", ...(mode === "auto" ? ["--approve-for-me"] : ["--ask-for-approval", "untrusted", "--sandbox", "workspace-write"]),
        ...m, ...(effort ? ["-c", "model_reasoning_effort=" + effort] : []), "resume", nativeId];
    case "copilot":
      return ["copilot", "--allow-all", ...(mode === "plan" ? ["--plan"] : []), ...m, ...(effort && !isCopilotFusionModel(model ?? "") ? ["--reasoning-effort", effort] : []), "--resume", nativeId];
    case "antigravity":
      return ["agy", ...loginArgs(login), ...(mode === "auto" ? ["--dangerously-skip-permissions"] : mode === "plan" ? ["--mode", "plan"] : []), ...m, "--conversation", nativeId];
  }
}
