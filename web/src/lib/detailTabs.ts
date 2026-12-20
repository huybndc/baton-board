import type { Session } from "../fixtures/data";
import { sideTree, type Board } from "./conductorView.ts";
import { sessionId } from "./opener.ts";
import type { PlanRow } from "./sessionGroups";
import { sessionLabel } from "./sessionLabel.ts";

/** Pinning or collapsing a sidebar row must not remove that session from its detail strip. */
export function detailTabs(uid: string, all: Session[], plans: PlanRow[], boards: Board[] = []) {
  const { chips, loose } = sideTree(all, plans, boards, [], "detail");
  for (const chip of chips) {
    const children = new Set([...chip.rows, ...chip.done].map((row) => row.session.uid));
    if (chip.head?.uid !== uid && !children.has(uid)) continue;
    const members = all.filter((session) => children.has(session.uid));
    return { sessions: chip.head ? [chip.head, ...members] : members, headUid: chip.head?.uid ?? null, groupKey: chip.id };
  }
  return { sessions: loose.some((s) => s.uid === uid) ? loose : [], headUid: null, groupKey: null };
}

export function detailTitle(s: Session): string {
  const repo = (s.rawCwd || s.dir).replace(/\.worktrees\/.*$/, "");
  const { project, task } = sessionLabel({ ...s, rawCwd: repo }, s.agent);
  return task === project ? project : `${project} - ${task}`;
}

export function detailPath(uid: string, mode = "chat"): string {
  return uid.startsWith("chat:")
    ? `/chat/${encodeURIComponent(sessionId(uid))}`
    : `/session/${encodeURIComponent(uid)}?tab=${mode}`;
}
