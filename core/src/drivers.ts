/** Mỗi agent một driver; chatRoutes chỉ biết giao diện này. Thêm agent = thêm một dòng vào DRIVERS. */
import type { DialogOptions, TurnSettings } from "./dialogModels.ts";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import type { Agent, Effort } from "./agents.ts";
import { acpDriver } from "./drivers/acp.ts";
import { ChatSession, type ChatState, type Stamped } from "./chat.ts";
import { CodexSession } from "./drivers/codex.ts";
import { AgyDriver } from "./drivers/agy.ts";

export interface Driver {
  readonly id: string;
  readonly cwd: string;
  readonly state: ChatState;
  /** commands still running after the turn; only the Claude driver reports it */
  readonly background?: number;
  /** Events after `since`, without transient deltas. */
  backlog(since?: number): Stamped[];
  subscribe(fn: (e: Stamped) => void): () => void;
  dialogOptions?(): DialogOptions | Promise<DialogOptions>;
  notice(text: string): void;
  send(text: string, imagePaths?: readonly string[], settings?: TurnSettings): void;
  answer(reqId: string, allow: boolean, message?: string, answers?: Record<string, string>): boolean;
  interrupt(): boolean;
  close(): void;
}

export interface DriverOpts {
  /** After a login switch only newer events belong to this native conversation. */
  requireResume?: boolean;
  nativeAfter?: number;
  nativeId?: string;
  login?: import("./accounts.ts").Login;
  mcp?: string[] | null;
  id: string;
  cwd: string;
  model?: string | null;
  effort?: Effort | null;
  mode?: string | null;
  /** Login folder env (CLAUDE_CONFIG_DIR, CODEX_HOME, …). */
  env?: Record<string, string>;
  /** Extra argv from the login (agy `--gemini_dir`). */
  args?: string[];
  /** Test seam: replaces the agent binary. */
  bin?: string;
}

/** `--allow-all`: Baton sessions do not stop to ask (Huy 4/12). */
export const COPILOT_ACP_ARGV = ["--acp", "--allow-all"];

export const DRIVERS: Record<string, (o: DriverOpts) => Driver> = {
  claude: (o) => new ChatSession(o),
  codex: (o) => new CodexSession(o),
  copilot: acpDriver({ bin: "copilot", argv: COPILOT_ACP_ARGV, label: "copilot" }),
  antigravity: (o) => new AgyDriver(o),
};

// Probe the executable before any prompt, worktree or driver side effects. A failed
// turn is never replayed in tmux. Cache only successful help reads until upgrade.
const capabilities = new Map<string, { stamp: string; reason?: string }>();
// Local --help takes 20-70 ms on the host. Bound a hung wrapper on a cold cache.
const HELP_TIMEOUT_MS = 1000;
export function missingProtocol(agent: Agent, help: string): string | undefined {
  if (agent === "copilot") return /(?:^|\s)--acp(?:\s|$)/m.test(help) ? undefined : "--acp";
  if (agent === "codex") return /^\s*app-server(?:\s|$)/m.test(help) ? undefined : "app-server";
  if (!help.includes("--input-format") || !help.includes("--output-format") || !help.includes("stream-json")) return "stream-json";
  if (agent === "claude" && !help.includes("--include-partial-messages")) return "--include-partial-messages";
}

export function dialogFallbackReason(agent: Agent, bin: string): string | undefined {
  if (!DRIVERS[agent]) return `${agent} chưa có driver hộp thoại`;
  const stat = statSync(bin);
  const stamp = [stat.ino, stat.size, stat.mtimeMs].join(":");
  const cached = capabilities.get(bin);
  if (cached?.stamp === stamp) return cached.reason;
  const result = spawnSync(bin, ["--help"], { encoding: "utf8", timeout: HELP_TIMEOUT_MS, killSignal: "SIGKILL" });
  // A failed probe does not establish a missing capability. In particular it
  // must not change the quota rules or send an already-failed job to tmux.
  if (result.error || result.status !== 0) return undefined;
  const missing = missingProtocol(agent, result.stdout + "\n" + result.stderr);
  const reason = missing ? `${agent} không có ${missing} trong --help` : undefined;
  capabilities.set(bin, { stamp, reason });
  return reason;
}
