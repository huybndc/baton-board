// Which agent a new head (đầu não) opens on: the first agent in the policy's `headOrder` that still
// has a usable login (under its quota threshold, not on standby, signed in). Never hard-coded:
// to prefer Antigravity later, change `headOrder` in ~/.mulmoterminal/baton-policy.json.
// Type-only imports: the tests load this file straight into node.
import type { AgentId } from "../fixtures/data";
import type { BatonStatusResponse } from "./batonApi";

const NAME: Record<AgentId, string> = { claude: "Claude", antigravity: "Antigravity", codex: "Codex", copilot: "Copilot" };

export interface HeadPick {
  agent: AgentId;
  accountId: string | null;
  /** one line for Huy: what was chosen, and why the ones before it were skipped */
  why: string;
}

export interface HeadOption {
  agent: AgentId;
  pick: HeadPick | null;
  reason: string | null;
}

function formatHeadResetClock(sec: number): string {
  const d = new Date(sec * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function blockedQuotaReason(rows: BatonStatusResponse["agents"], now_ms = Date.now()): string {
  let bestSec: number | null = null;
  let bestWindow: "fiveHour" | "sevenDay" | null = null;
  for (const r of rows) {
    const w = r.verdict.window ?? (r.fiveHour !== null && r.fiveHour !== undefined && r.threshold !== undefined && r.fiveHour >= r.threshold ? "fiveHour" : null);
    const sec = r.verdict.resetsAt_sec ?? (w === "fiveHour" ? r.fiveHourResetsAt_sec : w === "sevenDay" ? r.sevenDayResetsAt_sec : null) ?? null;
    if (typeof sec === "number" && Number.isFinite(sec) && sec * 1000 > now_ms) {
      if (bestSec === null || sec < bestSec) {
        bestSec = sec;
        bestWindow = w ?? null;
      }
    } else if (bestWindow === null && w) {
      bestWindow = w;
    }
  }
  const winText = bestWindow === "fiveHour" ? "5 giờ hết" : bestWindow === "sevenDay" ? "tuần hết" : "hết hạn mức";
  return bestSec !== null ? `${winText} - hồi ${formatHeadResetClock(bestSec)}` : winText;
}

export function headOptions(status: BatonStatusResponse, now_ms = Date.now()): HeadOption[] {
  const order = status.headOrder?.length ? status.headOrder : status.order;
  const seen = new Set<AgentId>();
  const list: AgentId[] = [];
  for (const agent of [...order, "claude", "antigravity", "codex", "copilot"] as AgentId[]) {
    if (!seen.has(agent) && agent in NAME) {
      seen.add(agent);
      list.push(agent);
    }
  }
  return list.map((agent) => {
    const rows = status.agents.filter((r) => r.agent === agent);
    const ok = rows.find((r) => r.verdict.ok && !r.standby && r.loginState !== "expired");
    if (ok) {
      const label = ok.accountId ? `${NAME[agent]} (${ok.label ?? ok.accountId})` : NAME[agent];
      return { agent, pick: { agent, accountId: ok.accountId ?? null, why: `${label} - bạn chọn trực tiếp` }, reason: null };
    }
    const r = rows[0];
    const reason = !r ? "chưa cấu hình" : r.standby ? "tạm nghỉ" : r.loginState === "expired" ? "hết phiên" : blockedQuotaReason(rows, now_ms);
    return { agent, pick: null, reason };
  });
}

export function pickHead(status: BatonStatusResponse): HeadPick | null {
  const order = status.headOrder?.length ? status.headOrder : status.order;
  const skipped: string[] = [];
  for (const agent of order) {
    const rows = status.agents.filter((r) => r.agent === agent);
    const ok = rows.find((r) => r.verdict.ok && !r.standby && r.loginState !== "expired");
    if (ok) {
      const label = ok.accountId ? `${NAME[agent]} (${ok.label ?? ok.accountId})` : NAME[agent];
      return { agent, accountId: ok.accountId ?? null, why: skipped.length ? `${label}; bỏ qua ${skipped.join("; ")}` : `${label}, đứng đầu thứ tự ưu tiên` };
    }
    if (rows.length) {
      const r = rows[0];
      skipped.push(`${NAME[agent]}: ${r.standby ? "đang tạm nghỉ" : r.loginState === "expired" ? "hết phiên đăng nhập" : (r.verdict.reason ?? "hết hạn mức")}`);
    }
  }
  return null;
}
