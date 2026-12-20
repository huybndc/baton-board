// The logins an agent can run on: its own home (no account id), plus the accounts listed in
// `baton-policy.json`, each with a login folder of its own. The list order is the order a new
// session tries them in. Nothing here reads a login file: a folder is only named and handed to
// the CLI.
//
//   "accounts": [{ "agent": "claude", "id": "limited", "label": "Hạn chế quota", "home": "~/.claude-limited" }]
//
// An entry with no `id` only says where the agent's own login stands in that order (first, if
// it is not listed).
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS, isAgent, type Agent } from "./agents.ts";
import { batonHome, defaultHome, rateLimitFile } from "./paths.ts";

export interface Login {
  agent: Agent;
  /** null: the agent's own login */
  accountId: string | null;
  /** the policy key: `claude`, `claude:limited` */
  key: string;
  /** what a list shows: `claude`, `claude - Hạn chế quota` */
  label: string;
  /** the account's login folder; null for the agent's own, whose environment is left alone */
  home: string | null;
  /** an account on someone else's subscription: held to a lower default threshold */
  quotaLimited: boolean;
}

export const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** How a request names the agent's own login. */
export const DEFAULT_ACCOUNT = "default";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const defaultLogin = (agent: Agent): Login => ({ agent, accountId: null, key: agent, label: agent, home: null, quotaLimited: false });

/** Linux (WSL or a plain distro). Mac's kernel release has no "darwin" in it, so a missing
 *  `/proc` is what tells it apart; tests name a kernel with BATON_KERNEL_RELEASE. */
const onLinux = (): boolean => {
  if (process.env.BATON_KERNEL_RELEASE !== undefined) return !/darwin/i.test(process.env.BATON_KERNEL_RELEASE);
  try {
    readFileSync("/proc/sys/kernel/osrelease", "utf8");
    return true;
  } catch {
    return false;
  }
};

/** Why this agent cannot have a second account here, or null when it can. `agy` keeps its login in
 *  a file under its own folder on Linux, WSL or not (`jetski-standalone-oauth-token-unified`,
 *  checked with 1.5.18 on WSL and 1.5.30 on Mint); on Mac it may use the keychain, which a separate
 *  folder does not move. */
export function accountsUnsupported(agent: Agent): string | null {
  if (agent === "copilot") return "Copilot has one account in Baton";
  if (agent === "antigravity" && !onLinux()) return "a second Antigravity account is only supported on Linux";
  return null;
}

/** An absolute folder out of `/…` or `~/…`; null for anything else (a relative one would mean a
 *  different login in every working directory). */
function accountHome(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 500 || raw.includes("\0")) return null;
  const full = raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw;
  return path.isAbsolute(full) ? path.resolve(full).normalize("NFC") : null;
}

const real = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** The `accounts` list → each agent's logins in order. A bad entry is left out and said why. */
export function parseAccounts(raw: unknown): { logins: Record<Agent, Login[]>; errors: string[] } {
  const logins = Object.fromEntries(AGENTS.map((a) => [a, [] as Login[]])) as unknown as Record<Agent, Login[]>;
  const errors: string[] = [];
  const homes = new Set(AGENTS.map((a) => `${a}\0${real(defaultHome(a))}`));
  if (raw !== undefined && !Array.isArray(raw)) errors.push("accounts must be a list");
  for (const [i, entry] of (Array.isArray(raw) ? raw : []).entries()) {
    const bad = (why: string): void => void errors.push(`accounts[${i}]: ${why}`);
    if (!isRecord(entry) || !isAgent(entry.agent)) {
      bad(`agent must be one of ${AGENTS.join(", ")}`);
      continue;
    }
    const { agent, id } = entry;
    const name = typeof entry.label === "string" ? entry.label.trim().slice(0, 24) : "";
    if (id === undefined || id === null) {
      if (entry.home !== undefined) bad("an entry with no id is the agent's own login and takes no home");
      else if (logins[agent].some((l) => l.accountId === null)) bad(`${agent}'s own login is listed twice`);
      else logins[agent].push({ ...defaultLogin(agent), label: name ? `${agent} - ${name}` : agent, quotaLimited: entry.quotaLimited === true });
      continue;
    }
    const unsupported = accountsUnsupported(agent);
    if (unsupported) bad(unsupported);
    else if (typeof id !== "string" || !ACCOUNT_ID_RE.test(id) || id === DEFAULT_ACCOUNT) bad("id must be a short lowercase name (a-z, 0-9, -, _), not `default`");
    else if (logins[agent].some((l) => l.accountId === id)) bad(`${agent}:${id} is listed twice`);
    else {
      const home = accountHome(entry.home);
      if (!home) bad("home must be an absolute path or start with ~/");
      else if (homes.has(`${agent}\0${real(home)}`)) bad(`home ${home} is already another ${agent} login`);
      else {
        homes.add(`${agent}\0${real(home)}`);
        // QuotaLimited unless said otherwise: forgetting the flag must not widen what may be used.
        logins[agent].push({ agent, accountId: id, key: `${agent}:${id}`, label: `${agent} - ${name || id}`, home, quotaLimited: entry.quotaLimited !== false });
      }
    }
  }
  for (const a of AGENTS) if (!logins[a].some((l) => l.accountId === null)) logins[a].unshift(defaultLogin(a));
  return { logins, errors };
}

/** What a login adds to its session's environment. The agent's own login adds nothing: Claude
 *  treats a variable that is merely set, even to the default folder, as another login. */
export function loginEnv(login: Login): Record<string, string> {
  if (login.home === null) return {};
  if (login.agent === "claude") return { CLAUDE_CONFIG_DIR: login.home };
  if (login.agent === "codex") return { CODEX_HOME: login.home };
  // agy uses the same desktop keyring item for every --gemini_dir. Named logins
  // must use the CLI's per-directory token store for both auth and later sessions.
  if (login.agent === "antigravity") return { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
  return {};
}

/** `agy` has no variable for its folder, only this flag (not in `--help`; checked with 1.5.18). It
 *  moves the login, settings and conversations and leaves HOME, so git and ssh keep working. */
export const loginArgs = (login: Login): string[] => (login.home !== null && login.agent === "antigravity" ? [`--gemini_dir=${login.home}`] : []);

/** Where this login's quota readings are cached: the shared file for the agent's own login, one
 *  per login folder for an account. */
export function quotaFile(login: Login): string {
  if (login.home === null) return rateLimitFile();
  const tag = createHash("sha256").update(login.home).digest("hex").slice(0, 12);
  return path.join(batonHome(), `rate-limits-${login.agent}-${tag}.json`);
}

/** The Claude account a login folder is signed in to: `oauthAccount.accountUuid` of its `.claude.json`
 *  (`~/.claude.json` for the agent's own login). Only that field is read; null when there is none. */
export function claudeAccountId(login: Login, homeDir = os.homedir()): string | null {
  const file = path.join(login.home ?? homeDir, ".claude.json");
  try {
    const stamp = statSync(file).mtimeMs;
    const known = accountCache.get(file);
    if (known && known.stamp === stamp) return known.id;
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    const account = isRecord(data) && isRecord(data.oauthAccount) ? data.oauthAccount.accountUuid : null;
    const id = typeof account === "string" && account.length > 0 ? account : null;
    accountCache.set(file, { stamp, id });
    return id;
  } catch {
    return null;
  }
}
// The policy is read on many requests and `.claude.json` is a few hundred KB: parse it again only when it changes.
const accountCache = new Map<string, { stamp: number; id: string | null }>();

/** Huy 2026-12-17: the own Claude login (~/.claude.json) had been signed in to the account owner's quotaLimited account,
 *  so its sessions spent the account owner's quota with none of the quotaLimited-account limits. When the own login is
 *  signed in to a quotaLimited account it is taken out of the list (nothing can run on it until Huy signs
 *  in again) and the reason is returned; work on that account goes through its own, guarded login. */
export function dropOwnLoginOnQuotaLimited(logins: Record<Agent, Login[]>, accountOf: (login: Login) => string | null = (l) => claudeAccountId(l)): string | null {
  const own = logins.claude.find((l) => l.accountId === null);
  if (!own || own.quotaLimited) return null;
  const id = accountOf(own);
  if (!id) return null;
  const match = logins.claude.find((l) => l.accountId !== null && l.quotaLimited && accountOf(l) === id);
  if (!match) return null;
  logins.claude = logins.claude.filter((l) => l !== own);
  const name = match.label.replace(/^claude - /, "");
  return `Nick Claude chính đang đăng nhập bằng Tài khoản hạn chế quota ${name}: Baton không chạy trên nick chính cho tới khi đăng nhập lại (claude, gõ /login). Muốn dùng ${name} thì chọn tài khoản ${name}.`;
}

/** True while the own Claude login is out because it is signed in to a quotaLimited account. */
export const ownClaudeLoginDropped = (logins: Record<Agent, Login[]>): boolean => !logins.claude.some((l) => l.accountId === null);
