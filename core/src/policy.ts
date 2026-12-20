// Who may take work: Standby, a quota threshold, an expiry date, for each login (`claude`,
// `claude:limited`), and which login a new session gets. Read from the same `baton-policy.json` the
// old backend used; a broken file falls back to defaults and is never overwritten. Only the rules
// Baton actually enforces are kept.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_ACCOUNT, defaultLogin, dropOwnLoginOnQuotaLimited, parseAccounts, quotaFile, type Login } from "./accounts.ts";
import { AGENTS, canReview, isAgent, type Agent } from "./agents.ts";
import { defaultHome, policyFile } from "./paths.ts";
import { loginState } from "./identity.ts";
import { MAX_AGE_MS, readCache, type Limits, type Window } from "./quota.ts";
import { QUOTA_LIMITED_START, stallTimeout } from "./stall.ts";
import { activeQuotaHit } from "./quotaHits.ts";

import { weeklyReset, type ResetInfo } from "./weeklyReset.ts";

export interface Rules {
  threshold: number;
  standby: boolean;
  manualPercent: number | null;
  expires: string | null;
  allowUnknown: boolean;
}

const rules = (over: Partial<Rules> = {}): Rules => ({ threshold: 90, standby: false, manualPercent: null, expires: null, allowUnknown: true, ...over });

/** Huy's standing rules: quotaLimited Codex ≤ 80% and never blind; Copilot until the semester ends. */
export const DEFAULTS: Record<Agent, Rules> = {
  claude: rules(),
  antigravity: rules(),
  codex: rules({ threshold: 80, allowUnknown: false }),
  copilot: rules({ expires: "2026-12-20" }),
};
const CAPS: Partial<Record<Agent, number>> = { codex: 80 };

const koreaTime = (now: Date) => new Date(now.getTime() + 9 * 3_600_000);
const koreaDate = (now: Date): string => koreaTime(now).toISOString().slice(0, 10);

/** The main Codex login may go to 100% while `agents.codex.proUntil` (a date in Korea) is still ahead;
 *  from that day on the cap is back by itself (Huy, 2026-12-05). Extra accounts keep the cap. */
function capOf(key: string, agents: Record<string, unknown>, now: Date): number {
  const own = agents[key];
  const until = key === "codex" && isRecord(own) ? own.proUntil : null;
  if (typeof until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(until) && koreaDate(now) < until) return 100;
  return CAPS[key.split(":")[0] as Agent] ?? 100;
}
/** A quotaLimited Claude account's threshold unless its entry says otherwise (both windows). */
export const QUOTA_LIMITED_CLAUDE_THRESHOLD = 50;
// Huy's quotaLimited-account rule: open below CAP, stop running sessions at STOP, never pass the hard ceiling.
export const QUOTA_LIMITED_CLAUDE_CAP = QUOTA_LIMITED_START;
export const QUOTA_LIMITED_CLAUDE_STOP = 83;
export const guardedClaude = (login: Login): boolean =>
  login.agent === "claude" && (login.quotaLimited || login.key === "claude:capped-2");

/** Capped A resets on Thursday night. Use the decision time in KST, never the cache timestamp. */
export function cappedWeeklyCap(login: Login, now: Date): number | undefined {
  if (login.key !== "claude:capped1" || !guardedClaude(login)) return undefined;
  const kst = koreaTime(now);
  return kst.getUTCDay() === 4 && kst.getUTCHours() >= 20 ? 100 : undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const pct = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : undefined);

export class PolicyFileUnreadable extends Error {}

/** The highest threshold an agent's logins may have. */
export const capFor = (agent: Agent): number => CAPS[agent] ?? 100;

/** The file as it is; {} when there is none. Throws when it cannot be read as an object. */
export const readPolicyRaw = (file = policyFile()): Record<string, unknown> => readRaw(file);

function readRaw(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return {};
    throw new PolicyFileUnreadable(`${file} could not be read; nothing was written`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PolicyFileUnreadable(`${file} is not valid JSON; fix it by hand, nothing was written`);
  }
  if (!isRecord(parsed)) throw new PolicyFileUnreadable(`${file} is not a JSON object; fix it by hand, nothing was written`);
  return parsed;
}

/** One entry of the file's `agents` over `base`; anything missing or malformed keeps the base. */
function readEntry(raw: unknown, base: Rules, cap: number): Rules {
  const r = isRecord(raw) ? raw : {};
  return {
    threshold: Math.min(pct(r.threshold) ?? base.threshold, cap),
    standby: typeof r.standby === "boolean" ? r.standby : base.standby,
    manualPercent: r.manualPercent === null ? null : (pct(r.manualPercent) ?? base.manualPercent),
    expires: typeof r.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.expires) ? r.expires : base.expires,
    allowUnknown: base.allowUnknown && (typeof r.allowUnknown === "boolean" ? r.allowUnknown : true),
  };
}

export interface Policy {
  /** by login key: every agent, and every configured account */
  rules: Record<Agent, Rules> & Record<string, Rules>;
  /** each agent's logins, in the order a new session tries them */
  logins: Record<Agent, Login[]>;
  /** account entries that were left out, and why */
  errors: string[];
  /** auto-archive idle sessions older than N minutes; null disables */
  autoArchiveIdleMinutes: number | null;
  /** close (free the process of) archived idle sessions after N hours; null disables */
  autoCloseArchivedHours: number | null;
  /** the order a new head (đầu não) tries agents in; every agent once, unknown names dropped */
  stallMs: number;
  resumeWithinMin: number;
  headOrder: Agent[];
  /** the order `agent: "auto"` tries agents in, per role */
  roleOrder: Record<Role, Agent[]>;
}

/** What a new piece of work is for, when the caller leaves the agent to Baton. */
export type Role = "worker" | "hard" | "review" | "head";
export const ROLES: readonly Role[] = ["worker", "hard", "review", "head"];
export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);

/** Huy, 2026-12-05: Codex for ordinary workers, Claude for hard work and review, Copilot coordinates,
 *  while Antigravity rests (Standby, so it is skipped like any blocked login). Once Standby is off,
 *  Antigravity comes before Codex again (Huy, 2026-12-01). */
export const DEFAULT_ROLE_ORDER: Record<Role, Agent[]> = {
  worker: ["antigravity", "codex", "claude", "copilot"],
  hard: ["claude", "antigravity", "codex", "copilot"],
  review: ["claude", "antigravity", "copilot"],
  head: ["copilot", "antigravity", "claude", "codex"],
};

const orderFrom = (raw: unknown, base: readonly Agent[]): Agent[] => {
  const named = Array.isArray(raw) ? raw.filter(isAgent) : [];
  return [...new Set([...named, ...base, ...AGENTS])];
};

/** An archived session keeps its agent process (~250MB each) until closed. */
export const AUTO_CLOSE_ARCHIVED_HOURS = 12;

const validReset = (sec: unknown): sec is number =>
  typeof sec === "number" && sec > 0 && sec * 1000 <= 8640000000000000;

/** Anchor once. A null anchor distinguishes a new opt-in with an expired cache from
 *  legacy Standby (no field), which may already have reached its first reset. */
function standbyWeek(saved: unknown, measured: unknown, nowMs: number, enabling: boolean) {
  if (validReset(saved)) {
    return nowMs >= saved * 1000 || (validReset(measured) && measured > saved) ? "release" : "keep";
  }
  if (!validReset(measured)) return "keep";
  if (measured * 1000 > nowMs) return measured;
  if (enabling) return null;
  return saved === null ? "keep" : "release";
}

/** Use the last measured window, even after the percentage grows stale. Never
 *  infer a release from the weekly display schedule or a five-hour window. */
function syncStandby(agents: Record<string, unknown>, logins: Policy["logins"], now: Date, enabling = new Set<string>()) {
  let updated: Record<string, unknown> | undefined;
  for (const agent of ["claude", "codex"] as const) {
    for (const login of logins[agent]) {
      const entry = agents[login.key];
      if (!isRecord(entry) || entry.standby !== true) continue;
      const reading = readCache(quotaFile(login))[agent];
      const measured = typeof reading?.reportedAt_ms === "number" ? reading.limits?.sevenDay?.resetsAt_sec : null;
      const action = standbyWeek(entry.standbyResetAt_sec, measured, now.getTime(), enabling.has(login.key));
      if (action === "keep") continue;
      updated ??= { ...agents };
      const next = { ...entry };
      if (action === "release") {
        next.standby = false;
        delete next.standbyResetAt_sec;
      } else {
        next.standbyResetAt_sec = action;
      }
      updated[login.key] = next;
    }
  }
  return updated;
}

export function loadPolicy(file = policyFile(), now = new Date()): Policy {
  let raw: Record<string, unknown> = {};
  try {
    raw = readRaw(file);
  } catch {
    // defaults, never widened by a broken file
  }
  let agents = isRecord(raw.agents) ? raw.agents : {};
  const { logins, errors } = parseAccounts(raw.accounts);
  const ownOnQuotaLimited = dropOwnLoginOnQuotaLimited(logins);
  if (ownOnQuotaLimited) errors.push(ownOnQuotaLimited);
  const updated = syncStandby(agents, logins, now);
  if (updated) {
    try {
      savePolicy({ ...raw, agents: updated }, file);
      agents = updated;
    } catch {
      errors.push("Could not save weekly Standby changes. Keeping the previous policy.");
    }
  }
  const rulesByKey = {} as Policy["rules"];
  for (const a of AGENTS) {
    rulesByKey[a] = readEntry(agents[a], DEFAULTS[a], capOf(a, agents, now));
    for (const login of logins[a]) {
      if (login.accountId === null) continue;
      // An account starts from its agent's rules, minus what belongs to that one login.
      const base: Rules = { ...rulesByKey[a], standby: false, manualPercent: null };
      if (a === "claude" && login.quotaLimited) base.threshold = QUOTA_LIMITED_CLAUDE_THRESHOLD;
      const cap = guardedClaude(login)
        ? QUOTA_LIMITED_CLAUDE_CAP : capOf(login.key, agents, now);
      rulesByKey[login.key] = readEntry(agents[login.key], base, cap);
    }
  }
  const rawAuto = raw.autoArchiveIdleMinutes;
  const autoArchiveIdleMinutes =
    typeof rawAuto === "number" && Number.isFinite(rawAuto) && rawAuto >= 1 && rawAuto <= 1440 ? Math.max(MIN_ARCHIVE_MINUTES, Math.floor(rawAuto)) : null;
  const rawClose = raw.autoCloseArchivedHours;
  const autoCloseArchivedHours =
    rawClose === null ? null : typeof rawClose === "number" && Number.isFinite(rawClose) && rawClose >= 1 && rawClose <= 720 ? Math.floor(rawClose) : AUTO_CLOSE_ARCHIVED_HOURS;
  const named = Array.isArray(raw.headOrder) ? raw.headOrder.filter(isAgent) : [];
  const headOrder = [...new Set([...named, ...AGENTS])];
  const rawRoles = isRecord(raw.roleOrder) ? raw.roleOrder : {};
  const roleOrder = Object.fromEntries(ROLES.map((r) => [r, orderFrom(rawRoles[r], DEFAULT_ROLE_ORDER[r])])) as Record<Role, Agent[]>;
  // orderFrom fills in every missing agent, even for old or incomplete configurations.
  roleOrder.review = roleOrder.review.filter(agent => canReview(agent));
  const minutes = isRecord(raw.quotaWatch) ? raw.quotaWatch.resumeWithinMin : undefined;
  const resumeWithinMin = typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0 ? minutes : 45;
  return { stallMs: stallTimeout(raw.stallMinutes), resumeWithinMin, rules: rulesByKey, logins, errors, autoArchiveIdleMinutes, autoCloseArchivedHours, headOrder, roleOrder };
}

export const MIN_ARCHIVE_MINUTES = 90;

export const loadRules = (file = policyFile()): Policy["rules"] => loadPolicy(file).rules;

export interface Patch {
  standby?: boolean;
  threshold?: number;
  manualPercent?: number | null;
}

/** Rewrite the file through `change`, which gets a copy of everything in it; whatever it does not
 *  touch is written back as it was. A file that cannot be read is never overwritten. */
export function updatePolicy(change: (raw: Record<string, unknown>) => void, file = policyFile()): void {
  const raw = readRaw(file);
  change(raw);
  savePolicy(raw, file);
}

function savePolicy(raw: Record<string, unknown>, file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
  renameSync(tmp, file);
}

/** `patches` by login key (`codex`, `claude:limited`); everything else in the file is kept. */
export function writePatch(patches: Record<string, Patch | undefined>, file = policyFile()): void {
  updatePolicy((raw) => {
    const agents = isRecord(raw.agents) ? raw.agents : {};
    const now = new Date();
    const enabling = new Set<string>();
    for (const [key, patch] of Object.entries(patches)) {
      const cap = capOf(key, agents, now);
      const next: Record<string, unknown> = isRecord(agents[key]) ? agents[key] : {};
      if (patch?.standby === true && next.standby !== true) enabling.add(key);
      if (patch?.standby === false || enabling.has(key)) delete next.standbyResetAt_sec;
      for (const [k, v] of Object.entries(patch ?? {})) {
        if (v === undefined) continue;
        next[k] = k === "threshold" && typeof v === "number" ? Math.min(v, cap) : v;
      }
      agents[key] = next;
    }
    raw.agents = syncStandby(agents, parseAccounts(raw.accounts).logins, now, enabling) ?? agents;
  }, file);
}

export const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Why a login may not take work, for a UI to say in its own words. */
export type BlockCode = "standby" | "past-expiry" | "no-reading" | "over-threshold" | "over-threshold-stale" | "quota-hit" | "no-folder" | "logged-out";

export interface Block {
  ok: false;
  reason: string;
  code: BlockCode;
  /** the window at or over the threshold (measured agents) */
  window?: "fiveHour" | "sevenDay" | null;
  percent?: number;
  threshold?: number;
  resetsAt_sec?: number | null;
}

export type Verdict = { ok: true } | Block;

export function verdict(r: Rules, name: string, used: number | null, today: string): Verdict {
  if (r.standby) return { ok: false, reason: `${name} is on Standby`, code: "standby" };
  if (r.expires !== null && today > r.expires) return { ok: false, reason: `${name} could be used until ${r.expires}`, code: "past-expiry" };
  if (used === null) return r.allowUnknown ? { ok: true } : { ok: false, reason: `${name} has no quota reading, and needs one`, code: "no-reading" };
  if (used >= r.threshold) return { ok: false, reason: `${name} is at ${Math.round(used)}% of its quota (limit ${r.threshold}%)`, code: "over-threshold", percent: Math.round(used), threshold: r.threshold };
  return { ok: true };
}

/** Choose the fullest window that actually blocks, ignoring expired stale readings. */
function overWindow(limits: Limits | undefined, threshold: number, weekly: number, now: number, stale: boolean) {
  const blocks = (w: Window | null | undefined, limit: number): w is Window =>
    !!w && w.usedPercentage >= limit && (!stale || (w.resetsAt_sec !== null && w.resetsAt_sec * 1000 > now));
  const five = limits?.fiveHour, week = limits?.sevenDay;
  if (blocks(week, weekly) && (!blocks(five, threshold) || week.usedPercentage > five.usedPercentage))
    return { ...week, window: "sevenDay" as const, threshold: weekly };
  if (blocks(five, threshold)) return { ...five, window: "fiveHour" as const, threshold };
  return null;
}

export interface AgentStatus extends ResetInfo {
  agent: Agent;
  accountId: string | null;
  key: string;
  label: string;
  /** the account's login folder; for the agent's own login, the CLI's folder */
  home: string;
  quotaLimited: boolean;
  /** what the last login check said: ok, expired (logged out), unknown (not checked yet / no check) */
  loginState: "ok" | "expired" | "unknown";
  usedPercent: number | null;
  source: "measured" | "manual" | "none";
  verdict: Verdict;
  standby: boolean;
  threshold: number;
  sevenDayThreshold: number;
  sevenDayStop?: number;
  expires: string | null;
  fiveHour: number | null;
  sevenDay: number | null;
  fiveHourResetsAt_sec: number | null;
  sevenDayResetsAt_sec: number | null;
  /** `verdict.code` when blocked */
  blockCode: BlockCode | null;
  manualPercent: number | null;
  reportedAt_ms: number | null;
  /** the last measurement, however old: a window that has not reset is still at least this full.
   *  `fiveHour` / `sevenDay` above carry only a reading fresh enough to be shown as now. */
  lastReading: { reportedAt_ms: number; fiveHour: Window | null; sevenDay: Window | null } | null;
}

/** One login's rules, reading and verdict. Without `login`: the agent's own. */
export function agentStatus(agent: Agent, all = loadRules(), now = new Date(), login: Login = defaultLogin(agent)): AgentStatus {
  const r = all[login.key] ?? all[agent];
  const metered = agent === "claude" || agent === "codex" || agent === "antigravity" ? agent : null;
  const file = quotaFile(login);
  const kept = metered ? readCache(file)[metered] : undefined;
  const last = kept?.limits && typeof kept.reportedAt_ms === "number" ? kept : null;
  const reading = last && now.getTime() - last.reportedAt_ms <= MAX_AGE_MS ? last : null;
  const values = [reading?.limits.fiveHour?.usedPercentage, reading?.limits.sevenDay?.usedPercentage]
    .filter((v): v is number => typeof v === "number");
  const measured = values.length ? Math.max(...values) : null;
  const used = measured ?? r.manualPercent;
  const source = measured !== null ? "measured" : r.manualPercent !== null ? "manual" : "none";
  const weeklyCap = cappedWeeklyCap(login, now);
  const weekly = weeklyCap ?? r.threshold;
  const blocked = overWindow(last?.limits, r.threshold, weekly, now.getTime(), measured === null);
  // A higher weekly reading must not hide a five-hour block. Manual readings keep the base limit.
  const freshBlock = measured !== null ? blocked : null;
  const threshold = freshBlock?.threshold ?? (measured !== null ? weekly : r.threshold);
  let v = verdict({ ...r, threshold }, login.key, freshBlock?.usedPercentage ?? used, localDay(now));
  if (blocked && measured === null && v.ok) {
    const percent = Math.round(blocked.usedPercentage);
    v = {
      ok: false,
      reason: `${login.key} was at ${percent}% of its quota when last measured (limit ${blocked.threshold}%), and that window has not reset`,
      code: "over-threshold-stale", percent, threshold: blocked.threshold,
    };
  }
  if (blocked && !v.ok && (v.code === "over-threshold-stale" || (measured !== null && v.code === "over-threshold"))) {
    v.window = blocked.window;
    v.resetsAt_sec = blocked.resetsAt_sec;
  }
  const hit = v.ok ? activeQuotaHit(login.key, now.getTime()) : null;
  if (hit) v = { ok: false, reason: `${login.key} đã báo hết quota`, code: "quota-hit", resetsAt_sec: Math.round(hit.until_ms / 1000) };
  return {
    ...weeklyReset(login.key, reading?.limits.sevenDay?.resetsAt_sec ?? last?.limits.sevenDay?.resetsAt_sec ?? null, now),
    agent,
    accountId: login.accountId,
    key: login.key,
    label: login.label,
    home: login.home ?? defaultHome(agent),
    quotaLimited: login.quotaLimited,
    loginState: loginState(login),
    usedPercent: used,
    source,
    verdict: v,
    standby: r.standby,
    threshold: r.threshold,
    sevenDayThreshold: weekly,
    ...(guardedClaude(login) ? { sevenDayStop: weeklyCap ?? QUOTA_LIMITED_CLAUDE_STOP } : {}),
    expires: r.expires,
    fiveHour: reading?.limits.fiveHour?.usedPercentage ?? null,
    sevenDay: reading?.limits.sevenDay?.usedPercentage ?? null,
    fiveHourResetsAt_sec: reading?.limits.fiveHour?.resetsAt_sec ?? null,
    sevenDayResetsAt_sec: reading?.limits.sevenDay?.resetsAt_sec ?? null,
    blockCode: v.ok ? null : v.code,
    manualPercent: r.manualPercent,
    reportedAt_ms: reading?.reportedAt_ms ?? null,
    lastReading: last ? { reportedAt_ms: last.reportedAt_ms, fiveHour: last.limits.fiveHour ?? null, sevenDay: last.limits.sevenDay ?? null } : null,
  };
}

/** The login a request names: an account id, or `default` / null for the agent's own. */
export const findLogin = (policy: Policy, agent: Agent, account: string | null): Login | undefined =>
  policy.logins[agent].find((l) => l.accountId === (account === DEFAULT_ACCOUNT ? null : account));

const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** A login a new piece of work passed over, and why. */
export interface Skip {
  accountId: string | null;
  key: string;
  code: BlockCode;
  reason: string;
  window?: "fiveHour" | "sevenDay" | null;
  percent?: number;
  threshold?: number;
  resetsAt_sec?: number | null;
}

export type LoginPick = { ok: true; login: Login; resetTie?: boolean; skipped: string[]; skips: Skip[] } | { ok: false; status: number; error: string; skips?: Skip[] };

/** The login a new piece of work runs on: the named one, or (account null) the first in order that
 *  may take it. onPurpose: true names the agent and login, "filter" names only the account,
 *  false is inferred. Only the first case can open a quotaLimited dialog with missing readings. */
export function pickLogin(agent: Agent, account: string | null = null, policy = loadPolicy(), now = new Date(), onPurpose: boolean | "filter" = account !== null, dialog = false): LoginPick {
  let candidates = policy.logins[agent];
  if (account !== null) {
    const named = findLogin(policy, agent, account);
    if (!named) {
      const known = candidates.map((l) => l.accountId ?? DEFAULT_ACCOUNT).join(", ");
      const why = policy.errors.length ? `. Left out of baton-policy.json: ${policy.errors.join("; ")}` : "";
      return { ok: false, status: 400, error: `no ${agent} account "${account}" (there is: ${known})${why}` };
    }
    candidates = [named];
  }
  const skips: Skip[] = [];
  const skip = (login: Login, b: Omit<Block, "ok">): void => void skips.push({ accountId: login.accountId, key: login.key, ...b });
  let best: { login: Login; reset: number; resetTie: boolean } | undefined;
  for (const login of candidates) {
    if (login.home !== null && !isDir(login.home)) {
      skip(login, { code: "no-folder", reason: `${login.key} has no login folder yet (${login.home}); log in once first` });
      continue;
    }
    // Only an account's own check counts here: the agent's own login is never held back by it.
    if (login.home !== null && loginState(login) === "expired") {
      skip(login, { code: "logged-out", reason: `${login.key} is logged out; log in again in Settings` });
      continue;
    }
    const status = agentStatus(agent, policy.rules, now, login);
    const v = status.verdict;
    const weeklyCap = cappedWeeklyCap(login, now);
    if (v.ok && dialog && guardedClaude(login)) {
      // Keep the dialog safety margin even for a default login marked quotaLimited.
      const shortOrManual = status.source === "manual" ? status.usedPercent : status.fiveHour;
      if ((shortOrManual ?? 0) >= QUOTA_LIMITED_CLAUDE_CAP || (status.sevenDay ?? 0) >= (weeklyCap ?? QUOTA_LIMITED_CLAUDE_CAP)) {
        skip(login, {code:"over-threshold", reason: login.key + " reached the quotaLimited account cap"});
        continue;
      }
      if ((onPurpose !== true || account === null) && (status.fiveHour === null || status.sevenDay === null)) {
        skip(login, {code:"no-reading", reason: login.key + " needs both quota windows"});
        continue;
      }
    }
    // An account named on purpose is tried even though it said it was out of quota earlier.
    if (v.ok || (onPurpose && v.code === "quota-hit" && !(dialog && guardedClaude(login)) && weeklyCap === undefined)) {
      const reset = status.fiveHourResetsAt_sec;
      if (status.fiveHour === null || status.sevenDay === null || reset === null || reset <= now.getTime()/1000 || !v.ok) {
        if (!best) return { ok:true, login, skips, skipped:skips.map(s=>s.reason) };
        continue;
      }
      if (!best || reset < best.reset) best = {login, reset, resetTie:!!best};
      else if (reset > best.reset) best.resetTie = true;
      continue;
    }
    const { ok: _ok, ...block } = v;
    skip(login, block);
  }
  if (best) return {ok:true, login:best.login, resetTie:best.resetTie, skips, skipped:skips.map(s=>s.reason)};
  const reasons = skips.map((s) => s.reason);
  return { ok: false, status: 409, error: candidates.length === 1 ? reasons[0] : `no ${agent} account can take work: ${reasons.join("; ")}`, skips };
}

/** One agent `agent: "auto"` looked at, and what it found. */
export interface Considered {
  agent: Agent;
  key: string | null;
  ok: boolean;
  /** known: a fresh measurement or a number Huy entered; unknown is never read as 0% used */
  quota: "known" | "unknown";
  usedPercent: number | null;
  source: AgentStatus["source"] | null;
  reportedAt_ms: number | null;
  threshold: number | null;
  code?: BlockCode;
  reason: string;
}

export interface AutoPickRecord {
  role: Role;
  agent: Agent;
  key: string;
  reason: string;
  considered: Considered[];
}

export type AutoPick =
  | ({ ok: true; login: Login; skips: Skip[] } & AutoPickRecord)
  | { ok: false; status: number; error: string; role: Role; considered: Considered[]; skips: Skip[] };

const ROLE_TEXT: Record<Role, string> = { worker: "việc thường", hard: "việc khó", review: "review", head: "điều phối" };

/** The agent and login a new piece of work gets when the caller names no agent: the first agent in
 *  the role's order whose login may take work with a known quota under its threshold; when no
 *  allowed login has a known quota, the first allowed one, said to be unknown. */
export function autoPick(role: Role, opts: { policy?: Policy; now?: Date; agents?: readonly Agent[]; account?: string | null; onPurpose?: boolean; dialog?: boolean } = {}): AutoPick {
  const policy = opts.policy ?? loadPolicy();
  const now = opts.now ?? new Date();
  const order = policy.roleOrder[role].filter((a) => !opts.agents || opts.agents.includes(a));
  const considered: Considered[] = [];
  const skips: Skip[] = [];
  const candidates: { agent: Agent; login: Login; known: boolean; resetTie?: boolean; status: AgentStatus; threshold: number }[] = [];
  for (const agent of order) {
    // An account filter on automatic routing does not identify a specific provider.
    const onPurpose = (opts.onPurpose ?? opts.account != null) ? "filter" : false;
    const p = pickLogin(agent, opts.account ?? null, policy, now, onPurpose, opts.dialog);
    for (const s of p.skips ?? []) {
      skips.push(s);
      considered.push({ agent, key: s.key, ok: false, quota: s.percent !== undefined ? "known" : "unknown", usedPercent: s.percent ?? null, source: null, reportedAt_ms: null, threshold: s.threshold ?? null, code: s.code, reason: s.reason });
    }
    if (!p.ok) {
      if (!p.skips?.length) considered.push({ agent, key: null, ok: false, quota: "unknown", usedPercent: null, source: null, reportedAt_ms: null, threshold: null, reason: p.error });
      continue;
    }
    const st = agentStatus(agent, policy.rules, now, p.login);
    const known = st.source !== "none";
    const threshold = st.sevenDay !== null && st.usedPercent === st.sevenDay ? st.sevenDayThreshold : st.threshold;
    candidates.push({ agent, login: p.login, known, resetTie:p.resetTie, status: st, threshold });
    const said = known ? `${st.usedPercent}% < ${threshold}% (${st.source === "manual" ? "nhập tay" : "đo mới"})` : "quota chưa rõ";
    considered.push({ agent, key: p.login.key, ok: true, quota: known ? "known" : "unknown", usedPercent: st.usedPercent, source: st.source, reportedAt_ms: st.reportedAt_ms, threshold, reason: `${p.login.key} nhận được việc, ${said}` });
  }
  const best = candidates.find((c) => c.known) ?? candidates[0];
  if (!best) {
    const error = `không agent nào nhận được ${ROLE_TEXT[role]}: ${considered.map((c) => c.reason).join("; ")}`;
    return { ok: false, status: 409, error, role, considered, skips };
  }
  const passed = considered.filter((c) => c.agent !== best.agent && order.indexOf(c.agent) < order.indexOf(best.agent));
  const why = best.known
    ? `quota ${best.status.usedPercent}% dưới ngưỡng ${best.threshold}%`
    : "không agent nào có số đo quota mới; quota chưa rõ, không tính là 0%";
  const reason = `${ROLE_TEXT[role]} → ${best.login.key}: ${why}${best.resetTie ? ", cửa sổ 5 giờ hồi sớm hơn" : ""}${passed.length ? `; bỏ qua ${passed.map((c) => `${c.key ?? c.agent} (${c.ok ? "quota chưa rõ" : (c.code ?? "không nhận")})`).join(", ")}` : ""}`;
  return { ok: true, role, agent: best.agent, login: best.login, key: best.login.key, reason, considered, skips };
}
