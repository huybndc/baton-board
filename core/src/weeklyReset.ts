import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type ResetInfo = { resetAt: string | null; resetSource: 'measured' | 'table' | 'estimated' | null };
const WEEK = 7 * 86400000;
/** Read the single source at runtime; never persist a second schedule in Baton. */
export function weeklyReset(key: string, measured: number | null, now = new Date(), file = process.env.BATON_RESET_SCHEDULE ?? join(homedir(), 'agent-notes/standards/workflow/agent-reset-schedule.md')): ResetInfo {
  if (key.split(':')[0] === 'copilot') return { resetAt: null, resetSource: null };
  if (typeof measured === 'number' && Number.isFinite(measured) && measured * 1000 > now.getTime() && measured * 1000 <= 8640000000000000)
    return { resetAt: new Date(measured * 1000).toISOString(), resetSource: 'measured' };
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return { resetAt: null, resetSource: null }; }
  for (const line of text.split('\n')) {
    const cells = line.split('|').map(s => s.trim());
    if (cells[1]?.match(/`([^`]+)`/)?.[1] !== key) continue;
    const date = cells[3]?.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    const time = cells[2]?.match(/\b\d{2}:\d{2}\b/)?.[0];
    if (!date || !time) break;
    let ms = Date.parse(`${date}T${time}:00+09:00`);
    if (!Number.isFinite(ms)) break;
    if (ms <= now.getTime()) ms += (Math.floor((now.getTime() - ms) / WEEK) + 1) * WEEK;
    return { resetAt: new Date(ms).toISOString(), resetSource: key.startsWith('antigravity') ? 'estimated' : 'table' };
  }
  return { resetAt: null, resetSource: null };
}
