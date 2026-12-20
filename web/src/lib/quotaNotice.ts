import { agents, type AgentId, type Quota, type Session } from "../fixtures/data.ts";
import { autoPick, blockOf, DEFAULT_ACCOUNT, fullName } from "./accounts.ts";

const PRIORITY: AgentId[] = ["claude", "antigravity", "codex", "copilot"];

function formatClock(sec: number): string {
  const d = new Date(sec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Short label for the session card preview: `quota hồi 20:50` / `quota đã hồi` / `hết quota`. */
export function formatQuotaReset(resetsAt_sec: number | null | undefined, now_ms = Date.now()): string {
  if (typeof resetsAt_sec !== "number" || !Number.isFinite(resetsAt_sec) || resetsAt_sec <= 0) return "hết quota";
  if (resetsAt_sec * 1000 <= now_ms) return "quota đã hồi";
  return `quota hồi ${formatClock(resetsAt_sec)}`;
}

/** Sentence for the purple banner: `Quota hồi lúc 20:50.` / `Quota đã hồi.` / ``. */
export function formatQuotaBannerReset(resetsAt_sec: number | null | undefined, now_ms = Date.now()): string {
  if (typeof resetsAt_sec !== "number" || !Number.isFinite(resetsAt_sec) || resetsAt_sec <= 0) return "";
  if (resetsAt_sec * 1000 <= now_ms) return "Quota đã hồi.";
  return `Quota hồi lúc ${formatClock(resetsAt_sec)}.`;
}

/** Browser tab title: `(2 hết quota) Baton` when any session stopped on quota, else `Baton`. */
export function quotaTabTitle(quotaCount: number): string {
  return quotaCount > 0 ? `(${quotaCount} hết quota) Baton` : "Baton";
}

/** Picks the best available agent + login for handing off a quota-stopped session, never picking the exhausted one. */
export function pickHandoffTarget(
  quotas: readonly Quota[],
  excludeKey?: string | null,
): { agent: AgentId; account: string | null } {
  const list = [...quotas];
  for (const agent of PRIORITY) {
    const picked = autoPick(list, agent).use;
    if (picked && picked.key !== excludeKey && !blockOf(picked)) {
      return { agent, account: picked.accountId ?? DEFAULT_ACCOUNT };
    }
    const alt = quotas.find((q) => q.agent === agent && q.key !== excludeKey && !blockOf(q));
    if (alt) return { agent, account: alt.accountId ?? DEFAULT_ACCOUNT };
  }
  return { agent: "antigravity", account: null };
}

/** Dedup key: at most one Windows notification per account per quota window. */
export function quotaNotificationWindowKey(
  accountKey: string,
  resetsAt_sec: number | null | undefined,
  now_ms = Date.now(),
): string {
  if (typeof resetsAt_sec === "number" && Number.isFinite(resetsAt_sec) && resetsAt_sec > 0) {
    return `${accountKey}:${Math.floor(resetsAt_sec / 60)}`;
  }
  return `${accountKey}:${Math.floor(now_ms / (30 * 60_000))}`;
}

export function sessionAccountKey(s: Pick<Session, "agent" | "accountId">): string {
  return s.accountId ? `${s.agent}:${s.accountId}` : s.agent;
}

export function sessionAccountDisplay(s: Pick<Session, "agent" | "accountId" | "accountLabel">, quotas: readonly Quota[]): string {
  const key = sessionAccountKey(s);
  const q = quotas.find((x) => x.key === key);
  if (q) return fullName(q);
  const base = agents[s.agent]?.name ?? s.agent;
  return s.accountLabel ? `${base} - ${s.accountLabel}` : base;
}

export interface QuotaNotificationPayload {
  accountKey: string;
  windowKey: string;
  title: string;
  body: string;
}

export interface OverQuotaSummary {
  window: "fiveHour" | "sevenDay" | null;
  windowLabel: string;
  percent: number;
  resetsAt_sec: number | null;
  resetClock: string;
  canAdjust: boolean;
}

export function overQuotaInfo(q: Quota, now_ms = Date.now()): OverQuotaSummary {
  const staleFive = q.last?.fiveHour && (q.last.fiveHour.resetsAt_sec === null || q.last.fiveHour.resetsAt_sec * 1000 > now_ms)
    ? q.last.fiveHour.usedPercentage : null;
  const staleWeek = q.last?.sevenDay && (q.last.sevenDay.resetsAt_sec === null || q.last.sevenDay.resetsAt_sec * 1000 > now_ms)
    ? q.last.sevenDay.usedPercentage : null;
  const five = q.five ?? staleFive ?? -1;
  const week = q.week ?? staleWeek ?? -1;
  const isFive = five >= q.threshold && five >= week;
  const isWeek = !isFive && week >= q.threshold;
  const window: "fiveHour" | "sevenDay" | null = isFive ? "fiveHour" : isWeek ? "sevenDay" : null;
  const percent = Math.round(Math.max(five, week, 0));
  const resetsAt_sec = window === "fiveHour"
    ? (q.account?.fiveResetsAt_sec ?? q.last?.fiveHour?.resetsAt_sec ?? null)
    : window === "sevenDay"
      ? (q.account?.weekResetsAt_sec ?? q.last?.sevenDay?.resetsAt_sec ?? null)
      : null;
  const resetClock = typeof resetsAt_sec === "number" && Number.isFinite(resetsAt_sec) && resetsAt_sec * 1000 > now_ms
    ? `hồi ${formatClock(resetsAt_sec)}`
    : "";
  const windowLabel = window === "fiveHour" ? "5 giờ" : window === "sevenDay" ? "tuần" : "";
  const canAdjust = percent < 100 && !q.account?.quotaLimited;
  return { window, windowLabel, percent, resetsAt_sec, resetClock, canAdjust };
}

export function overQuotaDismissKey(list: readonly Quota[], now_ms = Date.now()): string {
  return [...list]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((q) => {
      const info = overQuotaInfo(q, now_ms);
      const bucket = typeof info.resetsAt_sec === "number" && info.resetsAt_sec > 0
        ? Math.floor(info.resetsAt_sec / 60)
        : Math.floor(now_ms / (30 * 60_000));
      return `${q.key}:${info.window ?? "x"}:${bucket}`;
    })
    .join("|");
}

export function buildQuotaNotifications(
  quotaSessions: readonly Session[],
  quotas: readonly Quota[],
  now_ms = Date.now(),
): QuotaNotificationPayload[] {
  const groups = new Map<string, Session[]>();
  for (const s of quotaSessions) {
    if (s.status !== "quota") continue;
    const key = sessionAccountKey(s);
    const list = groups.get(key) ?? [];
    list.push(s);
    groups.set(key, list);
  }
  const out: QuotaNotificationPayload[] = [];
  for (const [accountKey, list] of groups.entries()) {
    const first = list[0];
    const display = sessionAccountDisplay(first, quotas);
    const resetsAt = list.map((s) => s.quotaResetsAt_sec).find((v): v is number => typeof v === "number" && v > 0) ?? null;
    const projects = list
      .map((s) => s.summary.split(/\s+(?:-|\u00b7)\s+/)[0] || s.dir.split("/").filter(Boolean).at(-1) || s.dir)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .slice(0, 4)
      .join(", ");
    const resetSentence = formatQuotaBannerReset(resetsAt, now_ms);
    const lines = [
      `${list.length} phiên dừng giữa chừng: ${projects}.`,
      resetSentence || null,
      "Bấm để mở Baton",
    ].filter(Boolean);
    out.push({
      accountKey,
      windowKey: quotaNotificationWindowKey(accountKey, resetsAt, now_ms),
      title: `${display} hết quota`,
      body: lines.join("\n"),
    });
  }
  return out;
}
