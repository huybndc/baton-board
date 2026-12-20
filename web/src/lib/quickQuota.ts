import type { Quota } from "../fixtures/data";
import { clock } from "./accounts.ts";

/** How close a quota row is to its threshold, for the sidebar "Hạn mức nhanh" box. */
export type QuickTone = "over" | "near" | "normal" | "unknown";

/** Points below the threshold at which a row turns yellow. */
export const NEAR_MARGIN = 15;

/** Only Claude and Codex report usage; Antigravity and Copilot are left out of every quota view. */
export function measuredQuotas(quotas: Quota[]): Quota[] {
  return quotas.filter((q) => q.agent === "claude" || q.agent === "codex");
}

/**
 * What is known of one window now. `fresh`: measured within the hour. `kept`: an older measurement
 * of a window that has not reset, so at least that much is still used. `reset`: the window has reset
 * since and nothing was measured after it (never read as 0%).
 */
export type WindowState =
  | { kind: "fresh"; pct: number }
  | { kind: "kept"; pct: number; measuredAt_ms: number; resetsAt_sec: number }
  | { kind: "reset"; measuredAt_ms: number | null }
  | { kind: "none" };

export function windowState(q: Quota, win: "five" | "week", now_ms = Date.now()): WindowState {
  const now = win === "five" ? q.five : q.week;
  if (now !== null && q.source === "manual") return { kind: "fresh", pct: now };
  const kept = (win === "five" ? q.last?.fiveHour : q.last?.sevenDay) ?? null;
  const reported = win === "five" ? q.account?.fiveResetsAt_sec : q.account?.weekResetsAt_sec;
  const resetsAt = (now !== null ? reported : null) ?? kept?.resetsAt_sec ?? null;
  const measuredAt = q.last?.reportedAt_ms ?? null;
  if (resetsAt !== null && resetsAt * 1000 <= now_ms) return { kind: "reset", measuredAt_ms: measuredAt };
  if (now !== null) return { kind: "fresh", pct: now };
  if (kept && resetsAt !== null && measuredAt !== null) return { kind: "kept", pct: Math.round(kept.usedPercentage), measuredAt_ms: measuredAt, resetsAt_sec: resetsAt };
  return { kind: "none" };
}

export const pctOf = (s: WindowState): number | null => (s.kind === "fresh" || s.kind === "kept" ? s.pct : null);

/** "7d 12%", "7d ≥ 62%", "7d đã hồi"; "" when nothing is known. */
export function windowText(label: string, s: WindowState): string {
  if (s.kind === "fresh") return `${label} ${s.pct}%`;
  if (s.kind === "kept") return `${label} ≥ ${s.pct}%`;
  return s.kind === "reset" ? `${label} đã hồi` : "";
}

/** The window to show when there is room for one: the fullest with a number, else one that reset. */
export function shownWindow(q: Quota, now_ms = Date.now()): { win: "5h" | "7d"; state: WindowState } {
  const both = [
    { win: "7d" as const, state: windowState(q, "week", now_ms) },
    { win: "5h" as const, state: windowState(q, "five", now_ms) },
  ];
  const numbered = both.filter((w) => pctOf(w.state) !== null).sort((a, b) => pctOf(b.state)! - pctOf(a.state)!);
  return numbered[0] ?? both.find((w) => w.state.kind === "reset") ?? { win: "7d", state: { kind: "none" } };
}

function ago(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} giờ trước` : `${Math.floor(hours / 24)} ngày trước`;
}

/** How old an old reading is and when its window resets; null when the number is current. */
export function windowNote(win: "5h" | "7d", state: WindowState, now_ms = Date.now()): string | null {
  if (state.kind === "kept") return `đo ${ago(now_ms - state.measuredAt_ms)}, ${win} hồi ${clock(state.resetsAt_sec, new Date(now_ms))}`;
  if (state.kind === "reset" && state.measuredAt_ms !== null) return `chưa đo lại từ ${clock(state.measuredAt_ms / 1000, new Date(now_ms))}`;
  return null;
}

export function readingNote(q: Quota, now_ms = Date.now()): string | null {
  const { win, state } = shownWindow(q, now_ms);
  return windowNote(win, state, now_ms);
}

export function windowTone(state: WindowState, threshold: number): QuickTone {
  const pct = pctOf(state);
  if (pct === null) return "unknown";
  if (pct >= threshold) return "over";
  if (pct >= threshold - NEAR_MARGIN) return "near";
  return "normal";
}

export function windowFillPct(state: WindowState, threshold: number): number | null {
  const pct = pctOf(state);
  if (pct === null || threshold <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((pct / threshold) * 100)));
}

export function windowShortText(state: WindowState): string {
  if (state.kind === "fresh") return `${state.pct}%`;
  if (state.kind === "kept") return `≥${state.pct}%`;
  return state.kind === "reset" ? "hồi" : "—";
}

export function peakOf(q: Quota, now_ms = Date.now()): number | null {
  return pctOf(shownWindow(q, now_ms).state);
}

export function quickTone(q: Quota, now_ms = Date.now()): QuickTone {
  return windowTone(shownWindow(q, now_ms).state, q.threshold);
}

/** Text colour class for the percentage: default text, yellow when near, muted when unknown. */
export function quickToneClass(tone: QuickTone): string {
  return tone === "near" ? "text-[var(--k-warn)]" : tone === "unknown" ? "text-[var(--k-mute)]" : "text-[var(--k-ink)]";
}

/**
 * Rows for the sidebar box: accounts that hit their threshold are left out (Settings still lists them).
 * The fullest usable rows come first so the yellow ones are seen; Claude, the main agent, keeps one row
 * (its account with the most room left) when it has a usable one.
 */
export function pickQuickQuotas(quotas: Quota[], max = 5): Quota[] {
  const usable = measuredQuotas(quotas).filter((q) => quickTone(q) !== "over");
  const scored = [...usable].sort((a, b) => (peakOf(b) ?? -1) - (peakOf(a) ?? -1));
  const claude = usable
    .filter((q) => q.agent === "claude")
    .sort((a, b) => (peakOf(a) ?? 101) - (peakOf(b) ?? 101))[0];
  if (!claude) return scored.slice(0, max);
  return [claude, ...scored.filter((q) => q.key !== claude.key).slice(0, max - 1)];
}
