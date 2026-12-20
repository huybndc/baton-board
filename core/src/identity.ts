// Is a login still logged in, and as whom. Asks the CLI's own status command, pointed at the
// login's folder, and keeps only yes/no, an email and a plan name. No login file is opened here
// and the command's output is never logged or passed on.
import { execFile } from "node:child_process";
import { loginArgs, loginEnv, quotaFile, type Login } from "./accounts.ts";
import { agentPath, resolveBin } from "./agents.ts";
import { defaultHome } from "./paths.ts";
import { noteClaudeOwner } from "./quota.ts";

export interface LoginCheck {
  /** null: could not tell (no CLI, timed out, unreadable answer, or no check for this agent) */
  loggedIn: boolean | null;
  email?: string;
  plan?: string;
  at_ms: number;
}

const TIMEOUT_MS = 15_000;
/** How long an answer stands before a status read asks again in the background. */
const FRESH_MS = { ok: 10 * 60_000, other: 60_000 };

const cache = new Map<string, LoginCheck>();
const inFlight = new Map<string, Promise<LoginCheck>>();

const cacheKey = (login: Login): string => `${login.agent}\0${login.home ?? defaultHome(login.agent)}`;

/** The status command for a login; null for an agent Baton cannot ask. */
export function checkArgv(login: Login): string[] | null {
  if (login.agent === "claude") return ["claude", "auth", "status", "--json"];
  if (login.agent === "codex") return ["codex", "login", "status"];
  if (login.agent === "antigravity") return ["agy", ...loginArgs(login), "login", "--status"];
  return null;
}

/** Official non-interactive logout command, scoped to this login. */
export function logoutArgv(login: Login): string[] | null {
  if (login.agent === "claude") return ["claude", "auth", "logout"];
  if (login.agent === "codex") return ["codex", "logout"];
  if (login.agent === "antigravity") return ["agy", ...loginArgs(login), "logout"];
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (v: unknown): string | undefined => (typeof v === "string" && v.trim() && v.length <= 200 ? v.trim() : undefined);

/** What a status command's exit code and output say. Only the fields named here are kept. */
export function parseCheck(agent: Login["agent"], code: number | null, stdout: string): Omit<LoginCheck, "at_ms"> {
  if (agent === "claude") {
    const start = stdout.indexOf("{");
    let o: unknown = null;
    try {
      o = start >= 0 ? JSON.parse(stdout.slice(start, stdout.lastIndexOf("}") + 1)) : null;
    } catch {
      o = null;
    }
    if (!isRecord(o) || typeof o.loggedIn !== "boolean") return { loggedIn: null };
    return o.loggedIn ? { loggedIn: true, email: short(o.email), plan: short(o.subscriptionType) } : { loggedIn: false };
  }
  if (agent === "codex") {
    if (/not logged in/i.test(stdout)) return { loggedIn: false };
    const m = /logged in(?: using (.+))?/i.exec(stdout);
    if (code === 0 && m) return { loggedIn: true, plan: short(m[1]?.split("\n")[0]) };
    return { loggedIn: null };
  }
  if (agent === "antigravity") return { loggedIn: code === null ? null : code === 0 };
  return { loggedIn: null };
}

/** Run one command against a login's folder. `code` null: not run, killed, or timed out. */
export function runFor(login: Login, argv: string[], timeout_ms = TIMEOUT_MS): Promise<{ code: number | null; stdout: string }> {
  const PATH = agentPath();
  const bin = resolveBin(argv[0], PATH);
  if (!bin) return Promise.resolve({ code: null, stdout: "" });
  return new Promise((resolve) => {
    execFile(
      bin,
      argv.slice(1),
      { env: { ...process.env, PATH, ...loginEnv(login) }, timeout: timeout_ms, maxBuffer: 256 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        const code = !e ? 0 : e.killed || typeof e.code !== "number" ? null : e.code;
        resolve({ code, stdout: `${stdout ?? ""}\n${stderr ?? ""}` });
      },
    ).stdin?.end();
  });
}

function remember(login: Login, check: LoginCheck): void {
  cache.set(cacheKey(login), check);
  if (login.agent !== "claude" || !check.loggedIn || !check.email) return;
  try {
    noteClaudeOwner(check.email, quotaFile(login));
  } catch {
    // an unwritable quota cache must not fail the login check
  }
}

/** Ask now (one at a time per login) and remember the answer. */
export function checkLogin(login: Login): Promise<LoginCheck> {
  const key = cacheKey(login);
  const running = inFlight.get(key);
  if (running) return running;
  const argv = checkArgv(login);
  const p = (async (): Promise<LoginCheck> => {
    if (!argv) return { loggedIn: null, at_ms: Date.now() };
    const r = await runFor(login, argv);
    return { ...parseCheck(login.agent, r.code, r.stdout), at_ms: Date.now() };
  })().then((c) => {
    if (inFlight.get(key) === p) {
      remember(login, c);
      inFlight.delete(key);
    }
    return c;
  });
  inFlight.set(key, p);
  return p;
}

export const cachedCheck = (login: Login): LoginCheck | undefined => cache.get(cacheKey(login));

/** Tests: start from nothing known. */
export function forgetAllChecks(): void {
  cache.clear();
}

export function forgetCheck(login: Login): void {
  cache.delete(cacheKey(login));
  inFlight.delete(cacheKey(login));
}

/** For tests and for a check whose answer is known another way. */
export function rememberCheck(login: Login, check: Omit<LoginCheck, "at_ms">, at_ms = Date.now()): void {
  remember(login, { ...check, at_ms });
}

/** What the last check said, without running one. */
export function loginState(login: Login): "ok" | "expired" | "unknown" {
  const c = cachedCheck(login);
  return c?.loggedIn === true ? "ok" : c?.loggedIn === false ? "expired" : "unknown";
}

/** Start a check in the background for each login whose answer is missing or old. */
export function refreshStale(logins: Login[], now_ms = Date.now()): void {
  if (process.env.BATON_LOGIN_CHECKS === "off") return;
  for (const login of logins) {
    if (!checkArgv(login)) continue;
    const c = cachedCheck(login);
    const ttl = c?.loggedIn === true ? FRESH_MS.ok : FRESH_MS.other;
    if (!c || now_ms - c.at_ms > ttl) void checkLogin(login);
  }
}
