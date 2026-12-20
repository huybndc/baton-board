import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { batonHome } from "./paths.ts";

/** A login that said it is out of quota (job error or session screen), blocked until its reset. */
export interface QuotaHit {
  at_ms: number;
  until_ms: number;
  source: string;
  /** the message named its reset time (otherwise until_ms is a guess) */
  explicit?: boolean;
}

/** No reset in the message: try the login again after this long. */
const UNKNOWN_RESET_MS = 60 * 60_000;

export const quotaHitsFile = (): string => path.join(batonHome(), "quota-hits.json");

export function readQuotaHits(): Record<string, QuotaHit> {
  try {
    const raw = JSON.parse(readFileSync(quotaHitsFile(), "utf8")) as unknown;
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, QuotaHit>) : {};
  } catch {
    return {};
  }
}

/** A hit still in force is not cut short: a message without a reset keeps it, a named reset keeps
 *  the later of the named ones and replaces a guess. A screen records once when it turns to quota (sessions.ts), so the same
 *  screen read again does not push the reset later. */
export function recordQuotaHit(key: string, resetsAt_sec: number | null, source: string, now_ms = Date.now()): void {
  const explicit = resetsAt_sec !== null && resetsAt_sec * 1000 > now_ms;
  const until_ms = explicit ? resetsAt_sec * 1000 : now_ms + UNKNOWN_RESET_MS;
  const hits = Object.fromEntries(Object.entries(readQuotaHits()).filter(([, h]) => typeof h?.until_ms === "number" && h.until_ms > now_ms));
  const held = hits[key];
  if (held && (!explicit || (held.explicit && held.until_ms >= until_ms))) return;
  hits[key] = { at_ms: now_ms, until_ms, source, explicit };
  const file = quotaHitsFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(hits, null, 2));
  renameSync(tmp, file);
}

export function activeQuotaHit(key: string, now_ms = Date.now()): QuotaHit | null {
  const h = readQuotaHits()[key];
  return h && typeof h.until_ms === "number" && h.until_ms > now_ms ? h : null;
}
