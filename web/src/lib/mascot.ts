// Which cell of public/mascots.png a session shows: one row per agent, one column per state.
import type { DisplayAgentId, SessionStatus } from "../fixtures/data";

const ROW: Partial<Record<DisplayAgentId, number>> = { claude: 0, antigravity: 1, codex: 2, copilot: 3 };
const COL: Record<SessionStatus, number> = { running: 0, review: 1, idle: 2, standby: 2, quota: 3, error: 4, interrupted: 1 };
const CROWN = 5;
/** states that ask for Huy keep their own face, orchestrator or not */
const ASKS: SessionStatus[] = ["review", "quota", "error", "interrupted"];

/** null: no drawing for this agent (a shell). */
export function mascotCell(agent: DisplayAgentId, status: SessionStatus, lead: boolean): { row: number; col: number } | null {
  const row = ROW[agent];
  if (row === undefined) return null;
  return { row, col: lead && !ASKS.includes(status) ? CROWN : COL[status] };
}
