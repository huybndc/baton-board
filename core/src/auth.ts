// Remote sign-in: one password Huy sets on this machine, an HttpOnly cookie per device. Only calls that
// come through a proxy (tailscale serve) need it; the browser, agents and scripts on this machine never do.
import { randomBytes, scrypt, createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { batonHome } from "./paths.ts";

export const authFile = (): string => path.join(batonHome(), "baton-auth.json");

export const COOKIE = "__Host-baton";
const TOKEN_DAYS = 30;
/** "Ghi nhớ thiết bị" unticked: cookie dies with the browser, token after this many hours. */
const SHORT_HOURS = 12;
const DAY = 86_400_000;
const PW_MAX = 200;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const LAST_USED_EVERY = 5 * 60_000;

// Every header a proxy in front of us adds. `tailscale serve` sends the first four and the X-Forwarded trio.
const PROXY_HEADERS = ["tailscale-user-login", "tailscale-user-name", "tailscale-headers-info", "tailscale-user-profile-pic", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip"];
const LOOPBACK_ADDR = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

type Req = { headers: http.IncomingHttpHeaders; socket: { remoteAddress?: string } };

export function isLoopbackPeer(req: Req): boolean {
  return LOOPBACK_ADDR.has(req.socket.remoteAddress ?? "");
}

/** True unless the call is plainly from this machine: a loopback socket, a loopback Host and no proxy
 *  header. The socket alone cannot tell (tailscale serve and the web proxy both connect from loopback). */
export function isRemote(req: Req): boolean {
  if (!isLoopbackPeer(req)) return true;
  const host = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d{1,5})?$/i.exec((req.headers.host ?? "").trim())?.[1].toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]") return true;
  return PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
}

type TokenRec = { hash: string; device: string; createdAt: string; lastUsedAt: string; expiresAt: string };
type Store = { password?: { salt: string; hash: string; changedAt: string }; tokens: TokenRec[]; failures: { at: string; source: string }[] };

function readStore(): Store {
  try {
    const raw = JSON.parse(readFileSync(authFile(), "utf8")) as Partial<Store>;
    return { password: raw.password, tokens: Array.isArray(raw.tokens) ? raw.tokens : [], failures: Array.isArray(raw.failures) ? raw.failures : [] };
  } catch {
    // missing or unreadable: no password, so remote stays closed
    return { tokens: [], failures: [] };
  }
}

function writeStore(s: Store): void {
  const file = authFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const derive = (pw: string, salt: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => scrypt(pw.normalize("NFC"), salt, 64, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))));

export class PasswordRule extends Error {}

export const passwordSet = (): boolean => !!readStore().password;

/** Sets or replaces the password; every signed-in device is signed out. */
export async function setPassword(pw: string, now = new Date()): Promise<void> {
  // No strength rule (Huy, 4-12): any non-empty password; the cap only bounds scrypt work.
  if (pw.length === 0) throw new PasswordRule("password is empty");
  if (pw.length > PW_MAX) throw new PasswordRule(`password is longer than ${PW_MAX} characters`);
  const salt = randomBytes(16);
  const hash = await derive(pw, salt);
  const s = readStore();
  writeStore({ ...s, password: { salt: salt.toString("base64"), hash: hash.toString("base64"), changedAt: now.toISOString() }, tokens: [] });
}

export async function verifyPassword(pw: string): Promise<boolean> {
  const stored = readStore().password;
  if (!stored || pw.length > PW_MAX) return false;
  const want = Buffer.from(stored.hash, "base64");
  const got = await derive(pw, Buffer.from(stored.salt, "base64"));
  return got.length === want.length && timingSafeEqual(got, want);
}

export function issueToken(device: string, now = new Date(), opts: { remember?: boolean } = {}): string {
  const token = randomBytes(32).toString("base64url");
  const s = readStore();
  const live = s.tokens.filter((t) => Date.parse(t.expiresAt) > now.getTime());
  const iso = now.toISOString();
  live.push({ hash: sha(token), device, createdAt: iso, lastUsedAt: iso, expiresAt: new Date(now.getTime() + (opts.remember === false ? SHORT_HOURS * 3_600_000 : TOKEN_DAYS * DAY)).toISOString() });
  writeStore({ ...s, tokens: live });
  return token;
}

export function tokenValid(token: string | undefined, now = new Date()): boolean {
  if (!token) return false;
  const s = readStore();
  const rec = s.tokens.find((t) => t.hash === sha(token));
  if (!rec || Date.parse(rec.expiresAt) <= now.getTime()) return false;
  if (now.getTime() - Date.parse(rec.lastUsedAt) > LAST_USED_EVERY) {
    rec.lastUsedAt = now.toISOString();
    writeStore(s);
  }
  return true;
}

/** True unless the token was issued with "Ghi nhớ thiết bị" unticked. */
export function tokenRemembered(token: string | undefined): boolean {
  const rec = token ? readStore().tokens.find((t) => t.hash === sha(token)) : undefined;
  return !rec || Date.parse(rec.expiresAt) - Date.parse(rec.createdAt) > DAY;
}

export function revokeToken(token: string | undefined): void {
  if (!token) return;
  const s = readStore();
  writeStore({ ...s, tokens: s.tokens.filter((t) => t.hash !== sha(token)) });
}

export function revokeAll(): void {
  const s = readStore();
  writeStore({ ...s, tokens: [] });
}

function recordFailure(source: string, now: Date): void {
  const s = readStore();
  const keep = s.failures.filter((f) => now.getTime() - Date.parse(f.at) < 7 * DAY).slice(-499);
  keep.push({ at: now.toISOString(), source });
  writeStore({ ...s, failures: keep });
}

export function deviceLabel(ua: string | undefined): string {
  const u = ua ?? "";
  if (/iPhone/.test(u)) return "iPhone";
  if (/iPad/.test(u)) return "iPad";
  if (/Android/.test(u)) return "Android";
  if (/Macintosh|Mac OS X/.test(u)) return "Mac";
  if (/Windows/.test(u)) return "Windows";
  if (/Linux/.test(u)) return "Linux";
  return "Thiết bị khác";
}

export function readCookie(header: string | undefined, name = COOKIE): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || undefined;
  }
  return undefined;
}

/** Wrong-password brakes: per source 5 misses lock 1 min, each later miss doubles it (max 15 min);
 *  more than 20 misses an hour from anywhere lock every remote sign-in for 15 min. In memory only. */
export class Limiter {
  private per = new Map<string, { fails: number; lockMs: number; until: number }>();
  private recent: number[] = [];
  private globalUntil = 0;

  retryAfter(source: string, now = Date.now()): number {
    const own = this.per.get(source)?.until ?? 0;
    return Math.max(0, own - now, this.globalUntil - now);
  }

  fail(source: string, now = Date.now()): void {
    const e = this.per.get(source) ?? { fails: 0, lockMs: 0, until: 0 };
    e.fails++;
    if (e.fails >= 5) {
      e.lockMs = e.lockMs ? Math.min(e.lockMs * 2, 15 * 60_000) : 60_000;
      e.until = now + e.lockMs;
    }
    this.per.set(source, e);
    this.recent = this.recent.filter((t) => now - t < 60 * 60_000);
    this.recent.push(now);
    if (this.recent.length > 20) this.globalUntil = now + 15 * 60_000;
  }

  succeed(source: string): void {
    this.per.delete(source);
  }
}

const sourceOf = (req: Req): string => {
  const login = req.headers["tailscale-user-login"];
  if (typeof login === "string" && login) return login;
  const fwd = req.headers["x-forwarded-for"];
  return (typeof fwd === "string" ? fwd.split(",")[0].trim() : "") || req.socket.remoteAddress || "?";
};

export const authorized = (req: Req, now = new Date()): boolean => !isRemote(req) || tokenValid(readCookie(req.headers.cookie), now);

/** Paths a remote caller may reach before signing in. */
export const OPEN_PATHS = new Set(["/api/auth/status", "/api/auth/login"]);

const cookieOn = (token: string, remember = true): string =>
  `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/${remember ? `; Max-Age=${TOKEN_DAYS * 86_400}` : ""}`;
const cookieOff = `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

export type AuthReply = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

/** `/api/auth/*`, or null for any other path. */
export async function authRoute(
  req: Req & { method?: string },
  pathname: string,
  readBody: () => Promise<Record<string, unknown>>,
  limiter: Limiter,
  opts: { loginDelayMs?: number } = {},
): Promise<AuthReply | null> {
  if (!pathname.startsWith("/api/auth/")) return null;
  const m = req.method ?? "GET";
  const remote = isRemote(req);
  const now = new Date();
  const token = readCookie(req.headers.cookie);
  const locked = (ms: number): AuthReply => {
    const secs = Math.ceil(ms / 1000);
    return { status: 429, body: { error: "too many wrong passwords", retryAfter: secs }, headers: { "retry-after": String(secs) } };
  };

  if (m === "GET" && pathname === "/api/auth/status") {
    const s = readStore();
    if (remote) {
      const wait = limiter.retryAfter(sourceOf(req), now.getTime());
      return { status: 200, body: { remote: true, passwordSet: !!s.password, loggedIn: tokenValid(token, now), ...(wait ? { retryAfter: Math.ceil(wait / 1000) } : {}) } };
    }
    const live = s.tokens.filter((t) => Date.parse(t.expiresAt) > now.getTime()).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
    return {
      status: 200,
      body: {
        remote: false,
        passwordSet: !!s.password,
        loggedIn: true,
        changedAt: s.password?.changedAt ?? null,
        devices: { count: live.length, last: live[0] ? { device: live[0].device, lastUsedAt: live[0].lastUsedAt } : null },
        failures7d: s.failures.filter((f) => now.getTime() - Date.parse(f.at) < 7 * DAY).length,
      },
    };
  }

  if (m === "POST" && pathname === "/api/auth/login") {
    if (!remote) return { status: 200, body: { ok: true, remote: false } };
    if (!passwordSet()) return { status: 409, body: { error: "password not set" } };
    const source = sourceOf(req);
    const wait = limiter.retryAfter(source, now.getTime());
    if (wait) return locked(wait);
    const body = await readBody();
    if (typeof body.password !== "string") return { status: 400, body: { error: "password must be a string" } };
    if (await verifyPassword(body.password)) {
      limiter.succeed(source);
      const ua = req.headers["user-agent"];
      const remember = body.remember !== false;
      return { status: 200, body: { ok: true }, headers: { "set-cookie": cookieOn(issueToken(deviceLabel(typeof ua === "string" ? ua : undefined), now, { remember }), remember) } };
    }
    await new Promise((r) => setTimeout(r, opts.loginDelayMs ?? 300));
    const at = Date.now();
    limiter.fail(source, at);
    recordFailure(source, now);
    const after = limiter.retryAfter(source, at);
    return after ? locked(after) : { status: 401, body: { error: "wrong password" } };
  }

  if (m === "POST" && pathname === "/api/auth/logout") {
    revokeToken(token);
    return { status: 200, body: { ok: true }, headers: { "set-cookie": cookieOff } };
  }

  if (m === "POST" && pathname === "/api/auth/password" && remote) {
    // From another device: signed in AND the current password; then every other device is signed out.
    if (!tokenValid(token, now)) return { status: 403, body: { error: "sign in first" } };
    const source = sourceOf(req);
    const wait = limiter.retryAfter(source, now.getTime());
    if (wait) return locked(wait);
    const body = await readBody();
    if (typeof body.current !== "string" || typeof body.password !== "string") return { status: 400, body: { error: "current and password must be strings" } };
    if (!(await verifyPassword(body.current))) {
      await new Promise((r) => setTimeout(r, opts.loginDelayMs ?? 300));
      const at = Date.now();
      limiter.fail(source, at);
      recordFailure(source, now);
      const after = limiter.retryAfter(source, at);
      return after ? locked(after) : { status: 401, body: { error: "wrong password" } };
    }
    limiter.succeed(source);
    const remember = tokenRemembered(token);
    try {
      await setPassword(body.password, now);
    } catch (e) {
      if (e instanceof PasswordRule) return { status: 400, body: { error: e.message } };
      throw e;
    }
    const ua = req.headers["user-agent"];
    return { status: 200, body: { ok: true }, headers: { "set-cookie": cookieOn(issueToken(deviceLabel(typeof ua === "string" ? ua : undefined), now, { remember }), remember) } };
  }

  if (m === "POST" && (pathname === "/api/auth/password" || pathname === "/api/auth/revoke-all")) {
    if (remote) return { status: 403, body: { error: "only on this machine" } };
    if (pathname === "/api/auth/revoke-all") {
      revokeAll();
      return { status: 200, body: { ok: true } };
    }
    const body = await readBody();
    if (typeof body.password !== "string") return { status: 400, body: { error: "password must be a string" } };
    try {
      await setPassword(body.password, now);
    } catch (e) {
      if (e instanceof PasswordRule) return { status: 400, body: { error: e.message } };
      throw e;
    }
    return { status: 200, body: { ok: true } };
  }

  return { status: 404, body: { error: "not found" } };
}
