// Shared session tree for the overview and sidebar. Each block represents
// one job run by a level-2 lead; its level-3 workers and its planned-but-unopened tasks are leaves.
// Repos are tags on a block, so a job that spans repos stays one block.
// The tests load this file straight into node, so runtime imports name their .ts file.
import type { Session } from "../fixtures/data";
import { isScratch, projectOf } from "./sessionLabel.ts";
import { headName, parentId, sessionId } from "./opener.ts";
import type { Decision, Plan, PlanRow, PlanTask } from "./sessionGroups";

export const MAX_BLOCKS = 4;
export const LOOSE = "Việc lẻ";

export type Leaf = { kind: "session"; session: Session } | { kind: "task"; task: PlanTask };

export interface Block {
  key: string;
  title: string;
  /** the level-2 session that runs the job; null for loose work or a job not opened yet */
  lead: Session | null;
  leaves: Leaf[];
  repos: string[];
  /** unanswered questions of this block */
  asks: Decision[];
  /** something here waits for Huy: a question, or a session asking, out of quota or failed */
  waiting: boolean;
  running: boolean;
}

export interface MindMap {
  /** the head when it runs inside Baton; null when it runs elsewhere */
  brain: Session | null;
  blocks: Block[];
  /** blocks beyond MAX_BLOCKS */
  overflow: number;
  /** every unanswered question of the plan, block or not */
  asks: Decision[];
  /** sessions under the head, the head included */
  sessionCount: number;
  running: number;
}

/** The repo a folder belongs to: the folder name, without a worktree's `.worktrees/<task>` tail. */
export function repoOf(cwd: string | null | undefined): string {
  const parts = (cwd ?? "").split("/").filter(Boolean);
  const wt = parts.findIndex((p) => p.endsWith(".worktrees"));
  if (wt >= 0) return parts[wt].slice(0, -".worktrees".length);
  return parts.at(-1) ?? "";
}

export function sidebarProject(s: Session): string {
  const cwd = s.rawCwd || s.dir;
  return isScratch(cwd) ? "Hỏi nhanh" : projectOf(repoOf(cwd)) || s.dir;
}

export function headFolder(brain: Session | null, children: Session[]): string {
  const projects = new Set(children.map(sidebarProject));
  if (projects.size > 1) return "Nhạc trưởng";
  return brain ? sidebarProject(brain) : projects.values().next().value ?? "Nhạc trưởng";
}

const ASKING: Session["status"][] = ["review", "quota", "error"];

export function buildMap(brainUid: string, all: Session[], plan: Plan | null): MindMap {
  const childrenOf = (uid: string) => all.filter((s) => parentId(s) === uid);
  const tasks = plan ? plan.waves.flatMap((w) => w.tasks) : [];
  const blockOfSession = new Map(tasks.flatMap((t) => (t.sessionId && t.block ? [[t.sessionId, t.block] as const] : [])));

  const blocks = new Map<string, Block>();
  const blockFor = (title: string, key = title): Block => {
    let b = blocks.get(key);
    if (!b) blocks.set(key, (b = { key, title, lead: null, leaves: [], repos: [], asks: [], waiting: false, running: false }));
    return b;
  };

  const children = childrenOf(brainUid);
  for (const c of children) {
    const kids = childrenOf(sessionId(c.uid));
    const named = blockOfSession.get(sessionId(c.uid));
    if (kids.length > 0 || named) {
      const b = named ? blockFor(named) : blockFor(c.summary || c.uid, `lead:${c.uid}`);
      if (!b.lead) b.lead = c;
      else b.leaves.push({ kind: "session", session: c });
      for (const k of kids) b.leaves.push({ kind: "session", session: k });
    } else {
      blockFor(LOOSE).leaves.push({ kind: "session", session: c });
    }
  }
  for (const t of tasks) {
    if (t.sessionId || t.done) continue;
    blockFor(t.block ?? LOOSE).leaves.push({ kind: "task", task: t });
  }
  const asks = plan ? plan.decisions.filter((d) => d.answer === null) : [];
  for (const d of asks) if (d.block) blockFor(d.block).asks.push(d);

  const sessionsIn = (b: Block) => [...(b.lead ? [b.lead] : []), ...b.leaves.flatMap((l) => (l.kind === "session" ? [l.session] : []))];
  for (const b of blocks.values()) {
    const ss = sessionsIn(b);
    b.repos = [...new Set(ss.map((s) => repoOf(s.rawCwd ?? s.dir)).filter(Boolean))];
    b.waiting = b.asks.length > 0 || ss.some((s) => ASKING.includes(s.status));
    b.running = ss.some((s) => s.status === "running");
  }
  const rank = (b: Block) => (b.waiting ? 0 : b.running ? 1 : 2);
  const ordered = [...blocks.values()].sort((a, b) => rank(a) - rank(b));

  const brain = all.find((s) => sessionId(s.uid) === brainUid) ?? null;
  const under = (uid: string): Session[] => childrenOf(uid).flatMap((c) => [c, ...under(sessionId(c.uid))]);
  const everyone = [...(brain ? [brain] : []), ...under(brainUid)];
  return {
    brain,
    blocks: ordered.slice(0, MAX_BLOCKS),
    overflow: Math.max(0, ordered.length - MAX_BLOCKS),
    asks,
    sessionCount: everyone.length,
    running: everyone.filter((s) => s.status === "running").length,
  };
}

export const HEAD_BRIEF = "Đọc và làm theo ~/.copilot/agents/dau-nao.agent.md.";

/** Heads: the sessions or plans others hang under, minus those that are themselves under one. */
export function headIds(sessions: Session[], plans: PlanRow[]): string[] {
  const parents = new Set(sessions.flatMap((s) => parentId(s) ? [parentId(s)!] : []));
  const ids = new Set([...sessions.filter(s => s.role === "head" && !s.handedOffTo).map(s => sessionId(s.uid)), ...parents, ...plans.filter((p) => p.plan).map((p) => p.id)]);
  const parentOf = new Map(sessions.map((s) => [sessionId(s.uid), parentId(s)]));
  return [...ids].filter((id) => !sessions.some(s => sessionId(s.uid) === id && s.handedOffTo) && (!parentOf.get(id) || !ids.has(parentOf.get(id)!)));
}

/** Whether `s` hangs (at any depth up to the 3-level cap) under `head`. */
export function inside(s: Session, head: string, all: Session[]): boolean {
  let p = parentId(s);
  for (let i = 0; p && i < 4; i++) {
    if (p === head) return true;
    const found = all.find((x) => sessionId(x.uid) === p);
    p = found ? parentId(found) : null;
  }
  return false;
}

export interface BandBlock extends Block {
  /** what the column shows: the lead first, then its workers and planned tasks, after the filter */
  cards: Leaf[];
}

export interface HeadBand {
  id: string;
  title: string;
  brain: Session | null;
  /** unanswered questions of the head's plan */
  asks: number;
  sessionCount: number;
  running: number;
  blocks: BandBlock[];
  overflow: number;
}

/** Group the visible list by head and job, followed by sessions
 *  under no head. `shown` is what passes the filter; `withTasks` keeps planned-but-unopened tasks
 *  (off while a status filter or search is on, since a task has neither). */
export function groupByHead(shown: Session[], all: Session[], plans: PlanRow[], withTasks: boolean): { heads: HeadBand[]; loose: Session[] } {
  const keep = new Set(shown.map((s) => s.uid));
  const planById = new Map(plans.map((p) => [p.id, p.plan ?? null]));
  const ids = headIds(all, plans);
  const heads: HeadBand[] = [];
  for (const id of ids) {
    const plan = planById.get(id) ?? null;
    const map = buildMap(id, all, plan);
    const blocks = map.blocks.flatMap((b): BandBlock[] => {
      const cards = [...(b.lead ? [{ kind: "session", session: b.lead } as Leaf] : []), ...b.leaves].filter((l) =>
        l.kind === "session" ? keep.has(l.session.uid) : withTasks,
      );
      return cards.length > 0 || b.asks.length > 0 ? [{ ...b, cards }] : [];
    });
    const brainShown = map.brain !== null && keep.has(map.brain.uid);
    if (blocks.length === 0 && !brainShown && !(withTasks && map.asks.length)) continue;
    heads.push({
      id,
      title: (map.brain?.role === "head" ? map.brain.summary : headName(id, all)) ?? plan?.title ?? map.brain?.summary ?? `Nhạc trưởng ${id.slice(0, 8)}`,
      brain: map.brain,
      asks: map.asks.length,
      sessionCount: map.sessionCount,
      running: map.running,
      blocks,
      overflow: map.overflow,
    });
  }
  const loose = shown.filter((s) => !ids.includes(sessionId(s.uid)) && !ids.some((h) => inside(s, h, all)));
  return { heads, loose };
}

interface OverviewRow {
  id: string;
  kind: "head" | "child" | "loose";
  /** A missing or filtered ancestor gives context without becoming an open session. */
  session: Session | null;
  title: string;
  /** One connector per ancestor. True continues the vertical line to the next sibling. */
  lines: boolean[];
}

/** Follow the sidebar's heads, but keep all jobs (map blocks are capped) and the
 * current sort order among siblings. Only matching sessions are actionable. */
export function overviewRows(shown: Session[], sorted: Session[], heads: HeadBand[]): OverviewRow[] {
  const visible = new Set(shown.map(s => s.uid));
  const byId = new Map(sorted.map(s => [sessionId(s.uid), s]));
  const needed = new Set<string>();
  for (const s of shown) {
    let id: string | null = sessionId(s.uid);
    while (id && !needed.has(id)) {
      needed.add(id);
      const current = byId.get(id);
      id = current ? parentId(current) : null;
    }
  }
  const children = new Map<string, Session[]>();
  for (const s of sorted) {
    const parent = parentId(s);
    if (!parent || !needed.has(sessionId(s.uid))) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(s);
  }
  const rows: OverviewRow[] = [];
  const used = new Set<string>();
  function visit(id: string, s: Session | null, title: string, lines: boolean[]) {
    if (used.has(id)) return;
    used.add(id);
    rows.push({ id, title, lines, kind: lines.length ? "child" : "head", session: s && visible.has(s.uid) ? s : null });
    const kids = children.get(id) ?? [];
    kids.forEach((child, i) => visit(sessionId(child.uid), child, child.summary, [...lines, i < kids.length - 1]));
  }
  for (const h of heads) {
    if (needed.has(h.id)) visit(h.id, h.brain, h.title, []);
  }
  for (const s of shown) {
    const id = sessionId(s.uid);
    if (!used.has(id)) rows.push({ id, kind: "loose", session: s, title: s.summary, lines: [] });
  }
  return rows;
}
