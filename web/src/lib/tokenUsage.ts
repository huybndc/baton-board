import type { SessionUsage } from "./batonApi";

const INT_FMT = new Intl.NumberFormat("en-US");

function safeCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function hasDisplayableUsage(usage: SessionUsage | null | undefined): usage is SessionUsage {
  if (!usage) return false;
  return safeCount(usage.total) > 0 || safeCount(usage.calls) > 0;
}

/**
 * Formats total token count into compact chip label such as "312k tok", "1.4M tok", "850 tok".
 */
export function formatTokenCompact(total: number): string {
  const n = safeCount(total);
  if (n < 1_000) return `${n} tok`;
  if (n < 10_000) {
    const k = (n / 1_000).toFixed(1).replace(/\.0$/, "");
    return `${k}k tok`;
  }
  if (n < 999_500) {
    return `${Math.round(n / 1_000)}k tok`;
  }
  const m = (n / 1_000_000).toFixed(1).replace(/\.0$/, "");
  return `${m}M tok`;
}

/**
 * Builds detailed tooltip text breaking down input / output / thinking / cache and call count.
 */
export function formatTokenTooltip(usage: SessionUsage): string {
  const total = safeCount(usage.total);
  const calls = safeCount(usage.calls);
  const input = safeCount(usage.input);
  const output = safeCount(usage.output);
  const thinking = safeCount(usage.thinking);
  const cacheRead = safeCount(usage.cache_read);
  const cacheWrite = safeCount(usage.cache_write);

  const lines = [
    `Tổng: ${INT_FMT.format(total)} token (${INT_FMT.format(calls)} lượt)`,
    `Input: ${INT_FMT.format(input)} - Output: ${INT_FMT.format(output)}`,
    `Thinking: ${INT_FMT.format(thinking)}`,
    `Cache: đọc ${INT_FMT.format(cacheRead)} - ghi ${INT_FMT.format(cacheWrite)}`,
  ];
  return lines.join("\n");
}

/**
 * Stable sorted key for the set of currently visible session IDs so usage polling
 * only reacts to visibility changes rather than 3s screen text refreshes.
 */
export function visibleSessionIdsKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(",");
}
