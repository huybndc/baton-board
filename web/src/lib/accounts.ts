// Words for accounts: names, why one is passed over, when a window resets. Shared by Settings,
// the new-session bar and the session page.
// Type-only imports: the tests load this file straight into node.
import type { AgentId, Quota } from "../fixtures/data";
import type { AccountSkip } from "./batonApi";

const NAME: Record<AgentId, string> = { claude: "Claude", antigravity: "Antigravity", codex: "Codex", copilot: "Copilot" };

export const DEFAULT_ACCOUNT = "default";

/** "Mặc định" for the agent's own login, else the account's label. */
export const accountName = (q: Pick<Quota, "accountId" | "accountLabel">): string => (q.accountId === null ? (q.accountLabel ?? "Mặc định") : (q.accountLabel ?? q.accountId));

/** "Claude - Acc B" */
export const fullName = (q: Pick<Quota, "agent" | "accountId" | "accountLabel">): string => `${NAME[q.agent]} - ${accountName(q)}`;

/** "23:40" today, "01/12 23:40" on another day. */
export function clock(sec: number | null | undefined, now = new Date()): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec)) return null;
  const d = new Date(sec * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? time : `${two(d.getDate())}/${two(d.getMonth() + 1)} ${time}`;
}

interface BlockLike {
  code?: string | null;
  reason?: string;
  window?: "fiveHour" | "sevenDay" | null;
  percent?: number;
  threshold?: number;
  resetsAt_sec?: number | null;
}

/** "5 giờ 52% ≥ ngưỡng 50%", "Đang Standby", … */
export function blockText(b: BlockLike): string {
  const win = b.window === "sevenDay" ? "Tuần" : b.window === "fiveHour" ? "5 giờ" : "Đã dùng";
  switch (b.code) {
    case "standby":
      return "Đang Standby";
    case "past-expiry":
      return "Hết hạn dùng";
    case "no-reading":
      return "Chưa đo được hạn mức (bắt buộc với Codex)";
    case "over-threshold":
      return `${win} ${b.percent}% ≥ ngưỡng ${b.threshold}%`;
    case "over-threshold-stale":
      return `${win} ${b.percent}% ≥ ngưỡng ${b.threshold}% (số đo cũ, chưa reset)`;
    case "logged-out":
      return "Hết đăng nhập";
    case "no-folder":
      return "Chưa có thư mục đăng nhập";
    default:
      return b.reason ?? "Bị chặn";
  }
}

/** The block plus ", đặt lại lúc 23:40" when known. */
export function blockWithReset(b: BlockLike): string {
  const at = clock(b.resetsAt_sec);
  return at ? `${blockText(b)}, đặt lại lúc ${at}` : blockText(b);
}

/** "5h 12% - tuần 31% - ngưỡng 50%" */
export function usageLine(q: Quota): string {
  if (q.five === null && q.week === null) return "Chưa có số liệu";
  const parts: string[] = [];
  if (q.five !== null) parts.push(`5h ${q.five}%`);
  if (q.week !== null) parts.push(`tuần ${q.week}%`);
  parts.push(`ngưỡng ${q.threshold}%`);
  return parts.join(" - ");
}

/** Why a login is passed over, from the core's block, or from the numbers an older core gave. */
export function blockOf(q: Quota): BlockLike | null {
  if (q.account) return q.account.block;
  if (q.standby) return { code: "standby" };
  const peak = q.five !== null || q.week !== null ? Math.max(q.five ?? 0, q.week ?? 0) : null;
  if (peak !== null && peak >= q.threshold) return { code: "over-threshold", percent: peak, threshold: q.threshold, window: (q.five ?? 0) >= (q.week ?? 0) ? "fiveHour" : "sevenDay" };
  return null;
}

export const loginsOf = (quotas: Quota[], agent: AgentId): Quota[] => quotas.filter((q) => q.agent === agent);

/** What "Tự chọn" would do now: the first login that may work, and the ones before it. */
export function autoPick(quotas: Quota[], agent: AgentId): { use: Quota | null; skipped: Quota[] } {
  const rows = loginsOf(quotas, agent);
  const skipped: Quota[] = [];
  for (const q of rows) {
    if (!blockOf(q)) return { use: q, skipped };
    skipped.push(q);
  }
  return { use: null, skipped };
}

/** A skip the core sent, named by the label the UI knows. */
export function skipName(s: AccountSkip, quotas: Quota[]): string {
  const q = quotas.find((r) => r.key === s.key);
  return q ? accountName(q) : (s.accountId ?? "Mặc định");
}

/** What the session page tells after Baton chose another account than the first. Kept for the
 *  session it was opened for; read once. */
export interface SwitchNotice {
  agent: AgentId;
  used: string;
  skipped: { name: string; why: string }[];
}

const noticeKey = (sessionId: string) => `baton:switch:${sessionId}`;

export function saveSwitchNotice(sessionId: string, n: SwitchNotice): void {
  try {
    sessionStorage.setItem(noticeKey(sessionId), JSON.stringify(n));
  } catch {
    // storage off: no notice
  }
}

export function readSwitchNotice(sessionId: string): SwitchNotice | null {
  try {
    const raw = sessionStorage.getItem(noticeKey(sessionId));
    return raw ? (JSON.parse(raw) as SwitchNotice) : null;
  } catch {
    return null;
  }
}

export function dropSwitchNotice(sessionId: string): void {
  try {
    sessionStorage.removeItem(noticeKey(sessionId));
  } catch {
    // ignore
  }
}
