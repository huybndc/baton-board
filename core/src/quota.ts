// Quota readings. Same cache file and shape as the old backend (`rate-limits.json`), so nothing is
// lost in the switch. Claude's reading arrives through its statusLine (bin/statusline.ts) from any
// Claude session Baton runs; Codex's through `codex app-server`, which costs no tokens.
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { agentPath, resolveBin } from "./agents.ts";
import { rateLimitFile } from "./paths.ts";

export interface Window {
  usedPercentage: number;
  resetsAt_sec: number | null;
}
export interface Limits {
  fiveHour: Window | null;
  sevenDay: Window | null;
}
interface Entry {
  limits: Limits;
  reportedAt_ms: number;
}
export type MeteredAgent = "claude" | "codex" | "antigravity";

/** `claudeOwner`: a hash of the address Claude's reading belongs to, never the address. */
type Cache = Partial<Record<MeteredAgent, Entry>> & { claudeOwner?: string };

/** A reading older than this says nothing about now. */
export const MAX_AGE_MS = 60 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function readCache(file = rateLimitFile()): Cache {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isRecord(raw) ? (raw as Cache) : {};
  } catch {
    return {};
  }
}

function saveCache(cache: Cache, file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache));
  renameSync(tmp, file);
}

/** Who this Claude login is now. When it is someone else than before, the reading kept for it was
 *  another account's quota and goes. */
export function noteClaudeOwner(email: string, file = rateLimitFile()): void {
  const cache = readCache(file);
  if (!cache.claude && !cache.claudeOwner) return;
  const owner = createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 16);
  if (cache.claudeOwner === owner) return;
  if (cache.claudeOwner) delete cache.claude;
  cache.claudeOwner = owner;
  saveCache(cache, file);
}

export function writeReading(agent: MeteredAgent, limits: Limits, now_ms = Date.now(), file = rateLimitFile()): void {
  const cache = readCache(file);
  cache[agent] = { limits, reportedAt_ms: now_ms };
  saveCache(cache, file);
}

export function freshReading(agent: MeteredAgent, now_ms = Date.now(), file = rateLimitFile()): Entry | null {
  const e = readCache(file)[agent];
  return e && now_ms - e.reportedAt_ms <= MAX_AGE_MS ? e : null;
}

/** Highest of the two windows, or null with no fresh reading. */
export function usedPercent(agent: MeteredAgent, now_ms = Date.now(), file = rateLimitFile()): number | null {
  const e = freshReading(agent, now_ms, file);
  if (!e) return null;
  const vals = [e.limits.fiveHour?.usedPercentage, e.limits.sevenDay?.usedPercentage].filter((v): v is number => typeof v === "number");
  return vals.length ? Math.max(...vals) : null;
}

/** The highest usage of any window that has not reset yet, however old the reading: usage only
 *  grows until a window resets, so this much is still used. */
export function standingPercent(agent: MeteredAgent, now_ms = Date.now(), file = rateLimitFile()): number | null {
  const limits = readCache(file)[agent]?.limits;
  const vals = [limits?.fiveHour, limits?.sevenDay].flatMap((w) => (w && w.resetsAt_sec !== null && w.resetsAt_sec * 1000 > now_ms ? [w.usedPercentage] : []));
  return vals.length ? Math.max(...vals) : null;
}

const windowFrom = (raw: unknown, usedKey: string, resetKey: string): Window | null => {
  if (!isRecord(raw)) return null;
  const used = num(raw[usedKey]);
  return used === null ? null : { usedPercentage: used, resetsAt_sec: num(raw[resetKey]) };
};

/** Claude statusLine payload → windows; null when it carries none (never read as 0%). */
export function claudeLimitsFrom(payload: unknown): Limits | null {
  if (!isRecord(payload) || !isRecord(payload.rate_limits)) return null;
  const fiveHour = windowFrom(payload.rate_limits.five_hour, "used_percentage", "resets_at");
  const sevenDay = windowFrom(payload.rate_limits.seven_day, "used_percentage", "resets_at");
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

/** The native /usage command prints reset dates without a year. Run it in UTC and
 * only accept a reset inside its own window, including dates just past New Year. */
export function printUsageLimits(response: unknown, observed: Date): Limits | null {
  if (!isRecord(response) || response.type !== "result" || response.local_command !== "usage"
    || response.num_turns !== 0 || response.is_error !== false || typeof response.result !== "string") return null;

  const summary = response.result.split("What's contributing to your usage?")[0];
  if (/\bas of\b|\bcached\b|last[- ]known|unavailable|rate[- ]limited/i.test(summary)) return null;
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const limits: Limits = { fiveHour: null, sevenDay: null };
  for (const line of summary.split(/\r?\n/)) {
    if (!/^(Current session|Current week \(all models\)):/.test(line)) continue;
    const match = /^(Current session|Current week \(all models\)): (\d{1,3})% used \u00b7 resets ([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::([0-5]\d))?(am|pm) \(UTC\)$/.exec(line.trimEnd());
    if (!match) return null;
    const [, label, percent, month, day, hour, minute, period] = match;
    const key = label === "Current session" ? "fiveHour" : "sevenDay";
    const monthIndex = months.indexOf(month);
    if (limits[key] || +percent > 100 || monthIndex < 0 || +hour < 1 || +hour > 12) return null;
    const year = observed.getUTCFullYear() + Number(observed.getUTCMonth() === 11 && monthIndex === 0);
    const reset = new Date(Date.UTC(year, monthIndex, +day, +hour % 12 + (period === "pm" ? 12 : 0), Number(minute ?? 0)));
    const ahead = reset.getTime() - observed.getTime();
    const hours = key === "fiveHour" ? 5 : 168;
    if (reset.getUTCDate() !== +day || ahead <= 0 || ahead > hours * 3600_000 + 60_000) return null;
    limits[key] = { usedPercentage: +percent, resetsAt_sec: reset.getTime() / 1000 };
  }
  return limits.fiveHour || limits.sevenDay ? limits : null;
}

/** `account/rateLimits/read` result → windows, matched by their length (primary/secondary order is
 *  not guaranteed): ~300 min is the 5h window, ~10080 min the 7d one. */
export function codexLimitsFrom(rateLimits: unknown): Limits | null {
  if (!isRecord(rateLimits)) return null;
  const parsed = [rateLimits.primary, rateLimits.secondary].flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const used = num(raw.usedPercent ?? raw.used_percent);
    const minutes = num(raw.windowDurationMins ?? raw.window_minutes);
    if (used === null || minutes === null) return [];
    return [{ minutes, window: { usedPercentage: used, resetsAt_sec: num(raw.resetsAt ?? raw.resets_at) } }];
  });
  const near = (target: number): Window | null => {
    const hits = parsed.filter((p) => Math.abs(p.minutes - target) <= 60).sort((a, b) => Math.abs(a.minutes - target) - Math.abs(b.minutes - target));
    return hits[0]?.window ?? null;
  };
  const fiveHour = near(300);
  const sevenDay = near(7 * 24 * 60);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

const CODEX_MIN_INTERVAL_MS = 5 * 60_000;
/** Probe state per cache file, i.e. per Codex login. */
const codexProbes = new Map<string, { lastAt: number; running: Promise<void> | null }>();

/** Ask `codex app-server` for one login's windows, at most every 5 minutes. `home`: an account's
 *  CODEX_HOME, null for Codex's own. Resolves when the probe ends; callers need not wait. */
export function maybeProbeCodex(home: string | null = null, file = rateLimitFile(), now_ms = Date.now()): Promise<void> {
  const state = codexProbes.get(file) ?? { lastAt: 0, running: null };
  codexProbes.set(file, state);
  if (state.running) return state.running;
  if (now_ms - state.lastAt < CODEX_MIN_INTERVAL_MS) return Promise.resolve();
  state.lastAt = now_ms;
  const pathVar = agentPath();
  const bin = resolveBin("codex", pathVar);
  // A login folder that is not there yet is left for the user to create by logging in.
  if (!bin || (home !== null && !existsSync(home))) return Promise.resolve();
  const running = new Promise<void>((resolve) => {
    let buf = "";
    let done = false;
    const env = { ...process.env, PATH: pathVar, ...(home !== null ? { CODEX_HOME: home } : {}) };
    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      child = spawn(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"], env });
    } catch {
      return resolve();
    }
    const finish = (): void => {
      if (done) return;
      done = true;
      state.running = null;
      clearTimeout(timer);
      child.kill();
      resolve();
    };
    const timer = setTimeout(finish, 6000);
    timer.unref();
    child.on("error", finish);
    child.on("close", finish);
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const msg: unknown = JSON.parse(line);
          if (isRecord(msg) && msg.id === 2) {
            const limits = isRecord(msg.result) ? codexLimitsFrom(msg.result.rateLimits) : null;
            if (limits) writeReading("codex", limits, Date.now(), file);
            finish();
            return;
          }
        } catch {
          // not a JSON line
        }
      }
    });
    const rpc = (o: object): string => `${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`;
    child.stdin.write(
      rpc({ id: 1, method: "initialize", params: { clientInfo: { name: "baton-core", version: "0.1" } } }) +
        rpc({ method: "notifications/initialized", params: {} }) +
        rpc({ id: 2, method: "account/rateLimits/read", params: {} }),
    );
  });
  state.running = running; // finish() runs only from a later event, so it clears this after
  return running;
}

/** `agy usage --json` output → windows (converted from remaining_fraction to usedPercentage). */
export function agyLimitsFrom(payload: unknown): Limits | null {
  if (!isRecord(payload) || payload.status !== "SUCCESS" || !isRecord(payload.command) || payload.command.name !== "usage") return null;
  const data = payload.command.data;
  if (!isRecord(data) || !Array.isArray(data.groups)) return null;
  const groups = data.groups.filter(isRecord);
  const geminiGroup = groups.find((g) => typeof g.name === "string" && /gemini/i.test(g.name)) ?? groups[0];
  if (!geminiGroup || !Array.isArray(geminiGroup.buckets)) return null;
  const parseBucket = (targetWindow: "5h" | "weekly"): Window | null => {
    const raw = (geminiGroup.buckets as unknown[]).find((b) => isRecord(b) && b.window === targetWindow);
    if (!isRecord(raw)) return null;
    const rem = num(raw.remaining_fraction);
    if (rem === null) return null;
    const used = Math.round(Math.max(0, Math.min(1, 1 - rem)) * 100);
    const parsedReset = typeof raw.reset_time === "string" && raw.reset_time ? Date.parse(raw.reset_time) : NaN;
    return { usedPercentage: used, resetsAt_sec: Number.isFinite(parsedReset) ? Math.floor(parsedReset / 1000) : null };
  };
  const fiveHour = parseBucket("5h");
  const sevenDay = parseBucket("weekly");
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

const AGY_MIN_INTERVAL_MS = 5 * 60_000;
const agyProbes = new Map<string, { lastAt: number; running: Promise<void> | null }>();

/** Ask `agy usage --json` for one login's windows, at most every 5 minutes (0 tokens). */
export function maybeProbeAgy(home: string | null = null, file = rateLimitFile(), now_ms = Date.now()): Promise<void> {
  const state = agyProbes.get(file) ?? { lastAt: 0, running: null };
  agyProbes.set(file, state);
  if (state.running) return state.running;
  if (now_ms - state.lastAt < AGY_MIN_INTERVAL_MS) return Promise.resolve();
  state.lastAt = now_ms;
  const pathVar = agentPath();
  const bin = resolveBin("agy", pathVar);
  if (!bin || (home !== null && !existsSync(home))) return Promise.resolve();
  const running = new Promise<void>((resolve) => {
    let buf = "";
    let done = false;
    const env = { ...process.env, PATH: pathVar, ...(home !== null ? { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" } : {}) };
    const args = [...(home !== null ? [`--gemini_dir=${home}`] : []), "usage", "--json"];
    let child: ChildProcessByStdio<null, Readable, null>;
    try {
      child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"], env });
    } catch {
      return resolve();
    }
    const finish = (): void => {
      if (done) return;
      done = true;
      state.running = null;
      clearTimeout(timer);
      child.kill();
      resolve();
    };
    const timer = setTimeout(finish, 8000);
    timer.unref();
    child.on("error", finish);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
    });
    child.on("close", () => {
      try {
        const limits = agyLimitsFrom(JSON.parse(buf.trim()));
        if (limits) writeReading("antigravity", limits, Date.now(), file);
      } catch {
        // not signed in or invalid JSON
      }
      finish();
    });
  });
  state.running = running;
  return running;
}
