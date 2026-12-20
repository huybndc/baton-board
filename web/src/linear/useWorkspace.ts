import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import type { Session } from "../fixtures/data";
import { useLive } from "../lib/liveStore";
import { headName } from "../lib/opener";
import { reportGroups, reportOwner } from "../lib/conductorView";
import type { ConductorState } from "../lib/useConductor";
import { useMailboxes } from "../lib/useMailboxes";
import { mailboxIds } from "../lib/mailboxPoll";
import { groupByHead, type HeadBand } from "../lib/mindMap";

export function useWorkspace(sorted: Session[], conductor: ConductorState) {
  const { sessions, archivedSessions, plans, connection } = useLive();
  const allSessions = useMemo(() => Array.from(new Map([...archivedSessions, ...sessions].map(s => [s.uid.replace(/^chat:/, ""), s])).values()), [sessions, archivedSessions]);
  const baseBands = useMemo(() => groupByHead(sorted, sessions, plans ?? [], true), [sorted, sessions, plans]);
  const { search } = useLocation();
  const choice = new URLSearchParams(search).get("head") ?? "all";
  const mailboxes = mailboxIds(baseBands.heads.flatMap(h => [h.id, ...(h.brain?.openedBy?.sessionId ? [h.brain.openedBy.sessionId] : [])]), conductor.boards, head => reportOwner(head, allSessions));
  const { boxes, error: mailError, reload, recordSent } = useMailboxes(mailboxes.hot, mailboxes.cold, conductor.boards.find(b => b.head.replace(/^chat:/, "") === choice.replace(/^chat:/, ""))?.ownerHead ?? reportOwner(choice, allSessions), connection.kind === "live");
  const transfers = Object.fromEntries(Object.entries(boxes).flatMap(([id, box]) => box.handedOffTo ? [[id, box.handedOffTo]] : []));
  const reports = reportGroups(conductor.boards, allSessions, ["ready"], transfers);
  const historyReports = reportGroups(conductor.boards, allSessions, ["ready", "accepted", "returned", "skipped", "working"], transfers);
  const reportCounts = Object.fromEntries(reports.map(g => [g.head, g.boards.length]));
  const reportTargets = Object.fromEntries(reports.map(g => [g.head, g.boards[0].head]));
  const allBands = { ...baseBands, heads: [...baseBands.heads] };
  for (const group of historyReports.filter(g => reportCounts[g.head] || g.head === choice)) if (!allBands.heads.some(h => h.id === group.head)) {
    const brain = sessions.find(s => s.uid.replace(/^chat:/, "") === group.head) ?? null;
    allBands.heads.push({ id: group.head, title: brain?.summary ?? headName(group.head, allSessions) ?? `Nhạc trưởng ${group.head.slice(0, 8)}`, brain, asks: 0, sessionCount: 0, running: 0, blocks: [], overflow: 0 } satisfies HeadBand);
  }
  const heads = allBands.heads.filter(h => !boxes[h.id]?.retired || reportCounts[h.id] || h.id === choice);
  const selectedHead = heads.find(h => h.id === (conductor.boards.find(b => b.head.replace(/^chat:/, "") === choice.replace(/^chat:/, ""))?.ownerHead ?? reportOwner(choice, allSessions, transfers)));
  const selected = selectedHead?.id ?? (choice === "loose" ? "loose" : "all");

  const retiredIds = new Set(allBands.heads.filter(h => boxes[h.id]?.retired).map(h => h.id));
  const loose = sorted.filter(s => allBands.loose.some(x => x.uid === s.uid) || retiredIds.has(s.openedBy?.sessionId ?? ""));
  return { sorted, allSessions, boxes, mailError, reload, recordSent, reports, historyReports, reportCounts,
    reportTargets, heads, selectedHead, selected, retiredIds, loose };
}
