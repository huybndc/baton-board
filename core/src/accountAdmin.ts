// Adding, logging in, ordering and removing accounts from the UI. An account is born in
// `pendingAccounts` with a fresh folder under ~/.mulmoterminal/accounts, and moves to the end of
// `accounts` only once its CLI says it is logged in: until then no session can pick it.
// Removing one deletes its folder, behind guards that keep every CLI's own folder, HOME and
// Baton's own folder out of reach. Nothing here opens a login file.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACCOUNT_ID_RE, accountsUnsupported, DEFAULT_ACCOUNT, loginArgs, loginEnv, quotaFile, type Login } from "./accounts.ts";
import { agentPath, AGENTS, resolveBin, type Agent } from "./agents.ts";
import { checkLogin, forgetCheck, logoutArgv, runFor, rememberCheck, cachedCheck, type LoginCheck } from "./identity.ts";
import { batonHome, defaultHome } from "./paths.ts";
import { capFor, loadPolicy, readPolicyRaw, updatePolicy, type Policy } from "./policy.ts";
import { runningJobs } from "./jobs.ts";
import { readMeta } from "./sessions.ts";
import * as tmux from "./tmux.ts";

export class AccountError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const accountsRoot = (): string => path.join(batonHome(), "accounts");
export const MARKER = ".baton-account";
const LABEL_MAX = 24;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface PendingAccount {
  agent: Agent;
  accountId: string;
  key: string;
  label: string;
  home: string;
  quotaLimited: boolean;
}

/** `pendingAccounts`: added but not logged in yet. Only folders Baton made are accepted. */
export function readPending(raw: Record<string, unknown> = readPolicyRaw()): PendingAccount[] {
  const list = Array.isArray(raw.pendingAccounts) ? raw.pendingAccounts : [];
  return list.flatMap((e): PendingAccount[] => {
    if (!isRecord(e) || !AGENTS.includes(e.agent as Agent) || typeof e.id !== "string" || !ACCOUNT_ID_RE.test(e.id) || typeof e.home !== "string") return [];
    if (path.dirname(path.resolve(e.home)) !== accountsRoot()) return [];
    const agent = e.agent as Agent;
    return [{ agent, accountId: e.id, key: `${agent}:${e.id}`, label: typeof e.label === "string" ? e.label.slice(0, LABEL_MAX) : e.id, home: path.resolve(e.home), quotaLimited: e.quotaLimited !== false }];
  });
}

const pendingLogin = (p: PendingAccount): Login => ({ agent: p.agent, accountId: p.accountId, key: p.key, label: `${p.agent} - ${p.label}`, home: p.home, quotaLimited: p.quotaLimited });

/** An id out of a label: `Acc C` → `acc-c`. */
export function idFromLabel(label: string): string {
  const s = label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return s && s !== DEFAULT_ACCOUNT ? s : "acc";
}

function readLabel(raw: unknown): string {
  const label = typeof raw === "string" ? raw.trim() : "";
  if (!label || label.length > LABEL_MAX) throw new AccountError(400, `label must be 1-${LABEL_MAX} characters`);
  return label;
}

/** Every id this agent has anywhere in the file, valid or not, so a new one never collides. */
function takenIds(agent: Agent, raw: Record<string, unknown>): Set<string> {
  const ids = new Set<string>([DEFAULT_ACCOUNT]);
  for (const list of [raw.accounts, raw.pendingAccounts]) {
    for (const e of Array.isArray(list) ? list : []) if (isRecord(e) && e.agent === agent && typeof e.id === "string") ids.add(e.id);
  }
  return ids;
}

export function addAccount(input: { agent: Agent; label: unknown; quotaLimited?: unknown; threshold?: unknown }): PendingAccount {
  const { agent } = input;
  const unsupported = accountsUnsupported(agent);
  if (unsupported) throw new AccountError(400, unsupported);
  const label = readLabel(input.label);
  if (input.quotaLimited !== undefined && typeof input.quotaLimited !== "boolean") throw new AccountError(400, "quotaLimited must be a boolean");
  const threshold = input.threshold;
  if (threshold !== undefined && (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 1 || threshold > 100)) throw new AccountError(400, "threshold must be 1-100");
  const raw = readPolicyRaw();
  const taken = takenIds(agent, raw);
  const stem = idFromLabel(label);
  let id = stem;
  for (let n = 2; taken.has(id) || existsSync(path.join(accountsRoot(), `${agent}-${id}`)); n++) {
    if (n > 99) throw new AccountError(409, "too many accounts with this label");
    id = `${stem.slice(0, 20)}-${n}`;
  }
  const home = path.join(accountsRoot(), `${agent}-${id}`);
  mkdirSync(accountsRoot(), { recursive: true, mode: 0o700 });
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(path.join(home, MARKER), `${JSON.stringify({ agent, id, createdAt: new Date().toISOString() })}\n`, { mode: 0o600 });
  const quotaLimited = input.quotaLimited !== false;
  updatePolicy((r) => {
    const pending = Array.isArray(r.pendingAccounts) ? [...r.pendingAccounts] : [];
    pending.push({ agent, id, label, home, quotaLimited });
    r.pendingAccounts = pending;
    if (typeof threshold === "number") {
      const agents = isRecord(r.agents) ? { ...r.agents } : {};
      const key = `${agent}:${id}`;
      agents[key] = { ...(isRecord(agents[key]) ? agents[key] : {}), threshold: Math.min(threshold, capFor(agent)) };
      r.agents = agents;
    }
  });
  return { agent, accountId: id, key: `${agent}:${id}`, label, home, quotaLimited };
}

export interface Found {
  login: Login;
  pending: boolean;
}

/** An account by its API id, including the CLI default. */
export function findAccount(agent: Agent, id: string, policy: Policy = loadPolicy()): Found | null {
  const listed = policy.logins[agent].find((l) => (l.accountId ?? DEFAULT_ACCOUNT) === id);
  if (listed) return { login: listed, pending: false };
  const p = readPending().find((x) => x.agent === agent && x.accountId === id);
  return p ? { login: pendingLogin(p), pending: true } : null;
}

function requireAccount(agent: Agent, id: string): Found {
  const found = findAccount(agent, id);
  if (!found) throw new AccountError(404, `no ${agent} account "${id}"`);
  return found;
}

/** The command a login pane runs. Codex can be asked for a device code (a phone has no localhost). */
export function loginArgv(login: Login, deviceAuth = false, pending = false): string[] {
  if (login.agent === "claude") return pending ? ["claude"] : ["claude", "auth", "login"];
  if (login.agent === "antigravity") return ["agy", ...loginArgs(login), ...(pending ? [] : ["login", "--no-browser"])];
  if (login.agent === "codex") return ["codex", "login", ...(deviceAuth ? ["--device-auth"] : [])];
  return ["copilot", "login", "--device-code"];
}

function loginLocation(login: Login) {
  const env: Record<string, string> = { HOME: os.homedir(), ...loginEnv(login) };
  // The long-lived tmux server may have been started under a different account.
  // Mirror the core's storage locations, including variables it deliberately leaves unset.
  const clear: string[] = [];
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (key in env) continue;
    const value = process.env[key];
    if (value === undefined) clear.push("-u", key);
    else env[key] = value;
  }
  const scope = createHash("sha256").update(JSON.stringify([login.home, env])).digest("hex");
  return { env, clear, scope };
}

const livePane = (key: string): tmux.TmuxSession | undefined => tmux.loginPanes().find((p) => p.login === key && !p.dead);

/** Open (or return the open) login pane for an account. */
export function openLogin(agent: Agent, id: string, opts: { deviceAuth?: boolean } = {}): { sessionId: string; reused: boolean; command: string } {
  const { login, pending } = requireAccount(agent, id);
  const argv = loginArgv(login, opts.deviceAuth === true, pending);
  const shown = [...Object.entries(loginEnv(login)).map(([k, v]) => `${k}=${v}`), ...argv].join(" ");
  const location = loginLocation(login);
  const open = livePane(login.key);
  if (open && open.relogin === !pending && open.loginScope === location.scope) return { sessionId: open.id, reused: true, command: shown };
  for (const old of tmux.loginPanes().filter((p) => p.login === login.key)) tmux.killSession(old.id);
  const PATH = agentPath();
  const bin = resolveBin(argv[0], PATH);
  if (!bin) throw new AccountError(400, `${argv[0]} is not installed (not found on PATH)`);
  if (login.home) mkdirSync(login.home, { recursive: true, mode: 0o700 });
  const sessionId = randomUUID();
  // BROWSER: the CLI prints the link instead of opening it in the browser that is already
  // logged in to another account (unverified for every CLI: the link is printed either way).
  const started = tmux.spawnSession({
    id: sessionId,
    cwd: login.home ?? os.homedir(),
    argv: ["/usr/bin/env", ...location.clear, bin, ...argv.slice(1)],
    env: { PATH, BROWSER: "false", ...location.env },
    login: login.key,
    relogin: !pending,
    loginScope: location.scope,
  });
  if (!started) throw new AccountError(500, "tmux could not start the login pane");
  forgetCheck(login);
  lastCheck.delete(login.key);
  return { sessionId, reused: false, command: shown };
}

/** The last sign-in link on a login pane's screen (not localhost). */
export function loginUrlOn(screen: string): string | null {
  const urls = [...screen.matchAll(/https:\/\/[^\s"'<>│]+/g)].map((m) => m[0].replace(/[.,;)]+$/, ""));
  const real = urls.filter((u) => !/^https:\/\/(localhost|127\.0\.0\.1)/.test(u));
  return real.length ? real[real.length - 1] : null;
}

export interface CheckResult {
  state: "ok" | "duplicate" | "waiting" | "failed";
  loggedIn: boolean | null;
  identity: { email?: string; plan?: string };
  duplicateOf?: { key: string; label: string };
  loginUrl: string | null;
  sessionId: string | null;
  paneAlive: boolean;
  /** true once the account is in `accounts` */
  listed: boolean;
  checkedAt_ms: number;
}

const CHECK_GAP_MS = 5000;
const lastCheck = new Map<string, number>();

/** Another login of this agent with the same email, checked recently or now. */
async function sameEmail(login: Login, email: string): Promise<Login | null> {
  const others = loadPolicy().logins[login.agent].filter((l) => l.key !== login.key);
  for (const other of others) {
    // asked now: an old answer could let a second login of the same person in
    const c: LoginCheck = await checkLogin(other);
    if (c.email && c.email.toLowerCase() === email.toLowerCase()) return other;
  }
  return null;
}

function promote(agent: Agent, id: string): void {
  updatePolicy((r) => {
    const pending = Array.isArray(r.pendingAccounts) ? r.pendingAccounts : [];
    const entry = pending.find((e) => isRecord(e) && e.agent === agent && e.id === id) as Record<string, unknown> | undefined;
    if (!entry) return;
    r.pendingAccounts = pending.filter((e) => e !== entry);
    if (Array.isArray(r.pendingAccounts) && r.pendingAccounts.length === 0) delete r.pendingAccounts;
    const accounts = Array.isArray(r.accounts) ? [...r.accounts] : [];
    if (!accounts.some((e) => isRecord(e) && e.agent === agent && e.id === id)) {
      accounts.push({ agent, id, label: entry.label, home: entry.home, quotaLimited: entry.quotaLimited !== false });
    }
    r.accounts = accounts;
  });
}

/** Is the account logged in now? Ok moves a pending account to the end of the list. At most one
 *  command per account every 5 seconds: a quicker call gets the last answer. */
export async function checkAccount(agent: Agent, id: string): Promise<CheckResult> {
  const found = requireAccount(agent, id);
  const { login } = found;
  const pane = tmux.loginPanes().find((p) => p.login === login.key);
  if (pane && pane.loginScope !== loginLocation(login).scope) {
    return { state: "failed", loggedIn: null, identity: {}, loginUrl: null, sessionId: null, paneAlive: false, listed: !found.pending, checkedAt_ms: Date.now() };
  }
  const paneAlive = !!pane && !pane.dead;
  const screen = pane ? (tmux.capture(pane.id, { history: 200 }) ?? "") : "";
  const details = { loginUrl: loginUrlOn(screen), sessionId: pane?.id ?? null, paneAlive, listed: !found.pending };
  // Listed accounts use one-shot login commands. A previous identity may still be valid
  // while the user is signing in, so wait for this command to finish before probing.
  if (pane?.relogin) {
    if (paneAlive || pane.exitStatus !== 0) {
      return { ...details, state: paneAlive ? "waiting" : "failed", loggedIn: null, identity: {}, checkedAt_ms: Date.now() };
    }
    // Copilot has no status command. Its OAuth login process reports success by exit code.
    if (agent === "copilot") rememberCheck(login, { loggedIn: true });
  }
  const now = Date.now();
  const recent = (agent === "copilot" || now - (lastCheck.get(login.key) ?? 0) < CHECK_GAP_MS) ? cachedCheck(login) : undefined;
  if (!recent) lastCheck.set(login.key, now);
  const c = recent ?? (await checkLogin(login));
  const base = { ...details, loggedIn: c.loggedIn, identity: { email: c.email, plan: c.plan }, checkedAt_ms: c.at_ms };
  if (c.loggedIn === true) {
    const dup = c.email ? await sameEmail(login, c.email) : null;
    if (dup) return { ...base, state: "duplicate", duplicateOf: { key: dup.key, label: dup.label }, listed: !found.pending };
    if (found.pending) promote(agent, id);
    return { ...base, state: "ok", listed: true };
  }
  return { ...base, state: paneAlive ? "waiting" : "failed", listed: !found.pending };
}

/** Move the agent's logins into `order` (account ids, `default` for the agent's own). */
export function reorderAccounts(agent: Agent, order: unknown): string[] {
  const current = loadPolicy().logins[agent].map((l) => l.accountId ?? DEFAULT_ACCOUNT);
  if (!Array.isArray(order) || order.length !== current.length || order.some((x) => typeof x !== "string") || new Set(order).size !== order.length || !current.every((x) => order.includes(x))) {
    throw new AccountError(400, `order must list each ${agent} login once: ${current.join(", ")}`);
  }
  updatePolicy((r) => {
    const accounts = Array.isArray(r.accounts) ? r.accounts : [];
    const mine = (e: unknown): boolean => isRecord(e) && e.agent === agent && (e.id === undefined || e.id === null ? e.home === undefined : current.includes(e.id as string));
    const byId = new Map<string, unknown>();
    for (const e of accounts) if (mine(e)) byId.set(isRecord(e) && typeof e.id === "string" ? e.id : DEFAULT_ACCOUNT, e);
    const first = accounts.findIndex(mine);
    const rest = accounts.filter((e) => !mine(e));
    const moved = (order as string[]).map((id) => byId.get(id) ?? (id === DEFAULT_ACCOUNT ? { agent } : null)).filter((e) => e !== null);
    const at = first < 0 ? rest.length : accounts.slice(0, first).filter((e) => !mine(e)).length;
    r.accounts = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  });
  return order as string[];
}

/** Rename, or mark quotaLimited / own. `default` is the agent's own login (shown as such only). */
export function patchAccount(agent: Agent, id: string, patch: { label?: unknown; quotaLimited?: unknown }): void {
  const label = patch.label === undefined ? undefined : readLabel(patch.label);
  if (patch.quotaLimited !== undefined && typeof patch.quotaLimited !== "boolean") throw new AccountError(400, "quotaLimited must be a boolean");
  if (label === undefined && patch.quotaLimited === undefined) throw new AccountError(400, "label or quotaLimited is required");
  const apply = (e: Record<string, unknown>): Record<string, unknown> => ({ ...e, ...(label !== undefined ? { label } : {}), ...(patch.quotaLimited !== undefined ? { quotaLimited: patch.quotaLimited } : {}) });
  if (id === DEFAULT_ACCOUNT) {
    updatePolicy((r) => {
      const accounts = Array.isArray(r.accounts) ? [...r.accounts] : [];
      const i = accounts.findIndex((e) => isRecord(e) && e.agent === agent && (e.id === undefined || e.id === null));
      if (i >= 0) accounts[i] = apply(accounts[i] as Record<string, unknown>);
      else {
        // not listed means first: say so where it stands
        const firstOfAgent = accounts.findIndex((e) => isRecord(e) && e.agent === agent);
        accounts.splice(firstOfAgent < 0 ? accounts.length : firstOfAgent, 0, apply({ agent }));
      }
      r.accounts = accounts;
    });
    return;
  }
  const found = requireAccount(agent, id);
  updatePolicy((r) => {
    const field = found.pending ? "pendingAccounts" : "accounts";
    const list = Array.isArray(r[field]) ? [...(r[field] as unknown[])] : [];
    const i = list.findIndex((e) => isRecord(e) && e.agent === agent && e.id === id);
    if (i < 0) throw new AccountError(404, `no ${agent} account "${id}"`);
    list[i] = apply(list[i] as Record<string, unknown>);
    r[field] = list;
  });
}

const under = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const realOr = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const both = (list: string[]): string[] => [...new Set(list.flatMap((p) => [path.resolve(p), realOr(p)]))];

/** Every CLI's own folder, where this process sees it and where it is by default. */
export function cliDirs(): string[] {
  const home = os.homedir();
  return both([path.join(home, ".claude"), path.join(home, ".gemini"), path.join(home, ".codex"), path.join(home, ".copilot"), ...AGENTS.map(defaultHome)]);
}

/** Folders an account's removal must never be, or hold: HOME, Baton's own, the CLIs' own. */
export const protectedDirs = (): string[] => both([os.homedir(), batonHome(), accountsRoot(), path.join(os.homedir(), ".config"), ...cliDirs()]);

/** Why `home` may not be deleted, or how it may: made by Baton, or named by hand (then the caller
 *  must repeat its path). */
export function removable(home: string): { ok: true; madeByBaton: boolean; exists: boolean } | { ok: false; reason: string } {
  const abs = path.resolve(home);
  if (abs === path.parse(abs).root) return { ok: false, reason: "the root folder" };
  for (const p of protectedDirs()) if (under(p, abs)) return { ok: false, reason: `${abs} is or holds ${p}` };
  for (const p of cliDirs()) if (under(abs, p)) return { ok: false, reason: `${abs} is inside ${p}` };
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return { ok: true, madeByBaton: false, exists: false };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: `${abs} is a symbolic link; Baton does not follow it` };
  if (!st.isDirectory()) return { ok: false, reason: `${abs} is not a folder` };
  const madeByBaton = path.dirname(abs) === accountsRoot() && existsSync(path.join(abs, MARKER));
  return { ok: true, madeByBaton, exists: true };
}

/** Live sessions and running jobs on this account. */
export function busyWith(agent: Agent, id: string): { sessions: { id: string; cwd: string; title: string }[]; jobs: { id: string; cwd: string }[] } {
  const live = new Set(tmux.listSessions().map((s) => s.id));
  const sessions = Object.entries(readMeta())
    .filter(([sid, m]) => m.agent === agent && (m.accountId ?? DEFAULT_ACCOUNT) === id && live.has(sid))
    .map(([sid, m]) => ({ id: sid, cwd: m.worktree?.path ?? m.cwd, title: m.prompt.split("\n")[0].slice(0, 80) }));
  const jobs = runningJobs()
    .filter((j) => j.agent === agent && (j.accountId ?? DEFAULT_ACCOUNT) === id)
    .map((j) => ({ id: j.id, cwd: j.cwd }));
  return { sessions, jobs };
}

/** Revoke the CLI login while retaining its folder and every setting in the policy. */
export async function logoutAccount(agent: Agent, id: string): Promise<void> {
  const { login } = requireAccount(agent, id);
  const argv = logoutArgv(login);
  if (!argv) throw new AccountError(400, "CLI này chỉ hỗ trợ đăng xuất trong phiên tương tác.");
  const { code } = await runFor(login, argv);
  if (code !== 0) throw new AccountError(502, "CLI chưa xác nhận đăng xuất. Hãy thử lại.");
  for (const pane of tmux.loginPanes().filter((p) => p.login === login.key)) tmux.killSession(pane.id);
  forgetCheck(login);
  rememberCheck(login, { loggedIn: false });
  lastCheck.delete(login.key);
}

/** Log out, delete the folder, and drop the account from the file. */
export async function removeAccount(agent: Agent, id: string, confirmHome: unknown): Promise<{ removed: string; home: string; deleted: boolean }> {
  const { login } = requireAccount(agent, id);
  if (!login.home) throw new AccountError(400, "the CLI's default account cannot be removed");
  const home = login.home;
  const busy = busyWith(agent, id);
  if (busy.sessions.length || busy.jobs.length) {
    throw new AccountError(409, `${login.key} still has ${busy.sessions.length} session(s) and ${busy.jobs.length} job(s) running; close them first`, { code: "busy", ...busy });
  }
  const can = removable(home);
  if (!can.ok) throw new AccountError(409, `${login.key}'s folder is not removed: ${can.reason}`, { code: "protected", home });
  if (can.exists && !can.madeByBaton && (typeof confirmHome !== "string" || path.resolve(confirmHome) !== path.resolve(home))) {
    throw new AccountError(409, `${home} was not made by Baton; send confirmHome with that path to delete it`, { code: "confirm-home", home });
  }
  for (const pane of tmux.loginPanes().filter((p) => p.login === login.key)) tmux.killSession(pane.id);
  const logout = logoutArgv(login);
  if (logout && can.exists) await runFor(login, logout);
  if (can.exists) rmSync(home, { recursive: true, force: true });
  updatePolicy((r) => {
    const drop = (list: unknown): unknown[] | undefined => (Array.isArray(list) ? list.filter((e) => !(isRecord(e) && e.agent === agent && e.id === id)) : undefined);
    const accounts = drop(r.accounts);
    if (accounts) r.accounts = accounts;
    const pending = drop(r.pendingAccounts);
    if (pending) {
      if (pending.length) r.pendingAccounts = pending;
      else delete r.pendingAccounts;
    }
    if (isRecord(r.agents) && login.key in r.agents) {
      const agents = { ...r.agents };
      delete agents[login.key];
      r.agents = agents;
    }
  });
  rmSync(quotaFile(login), { force: true });
  forgetCheck(login);
  lastCheck.delete(login.key);
  return { removed: login.key, home, deleted: can.exists };
}
