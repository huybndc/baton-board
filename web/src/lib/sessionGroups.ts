// Sessions under the orchestrator that opened them, with that orchestrator's plan. A plan holds
// intent only (core: plans.ts); whether a task runs comes from the real sessions here.
// The tests load this file straight into node, so runtime imports name their .ts file.
import type { Session, SessionStatus } from "../fixtures/data";
import { parentId, sessionId, headName } from "./opener.ts";
import { isScratch } from "./sessionLabel.ts";

export interface Decision {
  id: string;
  question: string;
  suggest: string;
  answer: string | null;
  block?: string;
}
export interface PlanTask {
  id: string;
  title: string;
  role: string;
  sessionId: string | null;
  waitsFor: string[];
  done: boolean;
  block?: string;
}
export interface Wave {
  name: string;
  tasks: PlanTask[];
}
export interface Plan {
  title: string;
  updatedAt: string;
  note: string;
  decisions: Decision[];
  waves: Wave[];
}
export type PlanRow = { id: string; plan: Plan; error?: undefined } | { id: string; error: string; plan?: undefined };

export const STATUS_META: Record<SessionStatus, { text: string; cls: string }> = {
  running: { text: "Đang chạy", cls: "info" },
  review: { text: "Chờ duyệt", cls: "warn" },
  quota: { text: "Hết quota", cls: "quota" },
  idle: { text: "Đã xong", cls: "good" },
  error: { text: "Lỗi", cls: "bad" },
  standby: { text: "Standby", cls: "" },
  interrupted: { text: "Gián đoạn", cls: "warn" },
};

export const BACKGROUND_META = { text: "Đang chạy nền", cls: "info" };

export const statusMeta = (s: Pick<Session, "status" | "background" | "handedOffTo" | "stalled">): { text: string; cls: string } => {
  if (s.handedOffTo) return { text: "Đã bàn giao", cls: "" };
  if (s.status === "running" && s.stalled) return { text: "Có thể treo", cls: "warn" };
  return s.background ? BACKGROUND_META : STATUS_META[s.status];
};

export interface Group {
  key: string;
  title: string;
  /** who orchestrates, shown beside a plan's title */
  by: string | null;
  orchestratorUid: string | null;
  /** the key is an orchestrator's session id, so it may have a plan */
  planable: boolean;
  plan: Plan | null;
  planError: string | null;
  pending: Decision[];
  wave: { at: number; of: number } | null;
  /** the rows to show, the orchestrator first */
  sessions: Session[];
  /** counted over every session of the group, pinned and filtered-out ones too */
  workers: number;
  running: number;
}

const unanswered = (plan: Plan): Decision[] => plan.decisions.filter((d) => d.answer === null);
const tasksOf = (plan: Plan): PlanTask[] => plan.waves.flatMap((w) => w.tasks);
const isActive = (plan: Plan): boolean => unanswered(plan).length > 0 || tasksOf(plan).some((t) => !t.done);

/** Ids of the sessions that opened another open session, or wrote a plan. */
export function orchestratorIds(all: Session[], plans: PlanRow[]): Set<string> {
  const transferred = new Set(all.filter(s => s.handedOffTo).map(s => sessionId(s.uid)));
  return new Set([...all.filter(s => s.role === "head" && !s.handedOffTo).map(s => sessionId(s.uid)), ...all.flatMap(s => parentId(s) ? [parentId(s)!] : []), ...plans.map(p => p.id)].filter(id => !transferred.has(id)));
}

/** Groups of `rows` (already filtered and sorted); `all` is every open session. `showEmpty`: also
 *  show a plan that still has work or questions when no row of it is listed. */
export function groupSessions(rows: Session[], all: Session[], plans: PlanRow[], showEmpty: boolean): Group[] {
  const planById = new Map(plans.map((p) => [p.id, p]));
  const orchestrators = orchestratorIds(all, plans);
  const listedIn = new Map<string, string>();
  for (const p of plans) for (const t of p.plan ? tasksOf(p.plan) : []) if (t.sessionId) listedIn.set(t.sessionId, p.id);

  const keyOf = (s: Session): string => {
    if (orchestrators.has(sessionId(s.uid))) return sessionId(s.uid);
    const by = s.openedBy;
    if (parentId(s)) return parentId(s)!;
    const planned = listedIn.get(sessionId(s.uid));
    if (planned) return planned;
    if ((!by || by.agent === "Huy") && isScratch(s.rawCwd)) return "quick-ask";
    if (by?.agent === "Huy") return "huy";
    return by?.agent ? `agent:${by.agent}` : "unknown";
  };

  const make = (key: string): Group => {
    const members = all.filter((s) => keyOf(s) === key);
    const workers = members.filter((s) => sessionId(s.uid) !== key);
    const planable = orchestrators.has(key);
    const row = planById.get(key);
    const plan = row?.plan ?? null;
    const self = all.find((s) => sessionId(s.uid) === key) ?? null;
    let title = key === "quick-ask" ? "Hỏi nhanh" : key === "huy" ? "Bạn tự mở" : key === "unknown" ? "Chưa rõ ai mở" : key.replace(/^agent:/, "");
    let by: string | null = null;
    if (planable) {
      const agent = all.find((s) => s.openedBy?.sessionId === key)?.openedBy?.agent;
      const name = agent ? `${agent} (${key.slice(0, 8)})` : null;
      const signed = headName(key, all);
      title = signed ?? plan?.title ?? name ?? self?.summary ?? `Nhạc trưởng (${key.slice(0, 8)})`;
      by = plan ? (name ?? `Nhạc trưởng (${key.slice(0, 8)})`) : null;
    } else if (key.startsWith("agent:")) {
      title = members.find((s) => s.openedBy?.name)?.openedBy?.name ?? title;
    }
    const at = plan ? plan.waves.findIndex((w) => w.tasks.some((t) => !t.done)) : -1;
    return {
      key,
      title,
      by,
      orchestratorUid: self ? self.uid : null,
      planable,
      plan,
      planError: row?.error ?? null,
      pending: plan ? unanswered(plan) : [],
      wave: plan && plan.waves.length > 0 ? { at: at < 0 ? plan.waves.length : at + 1, of: plan.waves.length } : null,
      sessions: [],
      workers: workers.length,
      running: workers.filter((s) => s.status === "running").length,
    };
  };

  const groups = new Map<string, Group>();
  const groupFor = (key: string): Group => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = make(key)));
    return g;
  };
  for (const s of rows) {
    const g = groupFor(keyOf(s));
    if (sessionId(s.uid) === g.key) g.sessions.unshift(s);
    else g.sessions.push(s);
  }
  if (showEmpty) for (const p of plans) if (!p.plan || isActive(p.plan)) groupFor(p.id);
  return [...groups.values()].sort((a, b) => Number(a.pending.length === 0) - Number(b.pending.length === 0));
}

/** The numbers (from 1) of the unanswered questions a task waits on. */
export function waitingOn(task: PlanTask, plan: Plan): number[] {
  return plan.decisions.flatMap((d, i) => (d.answer === null && task.waitsFor.includes(d.id) ? [i + 1] : []));
}

/** `early`: running although a question it waits on has no answer. `ended`: its session stopped and
 *  the task is not checked off yet. */
export type TaskState = "done" | "unopened" | "running" | "early" | "review" | "quota" | "error" | "ended" | "closed";

export function taskState(task: PlanTask, plan: Plan, byId: Map<string, Session>): TaskState {
  if (task.done) return "done";
  if (!task.sessionId) return "unopened";
  const s = byId.get(task.sessionId);
  if (!s) return "closed";
  if (s.status === "running") return waitingOn(task, plan).length > 0 ? "early" : "running";
  return s.status === "review" || s.status === "quota" || s.status === "error" ? s.status : "ended";
}

export const TASK_META: Record<TaskState, { text: string; cls: string }> = {
  done: { text: "Đã xong", cls: "good" },
  unopened: { text: "Chưa mở", cls: "" },
  running: { text: "Đang chạy", cls: "info" },
  early: { text: "Chạy sớm", cls: "warn" },
  review: { text: "Chờ duyệt", cls: "warn" },
  quota: { text: "Hết quota", cls: "quota" },
  error: { text: "Lỗi", cls: "bad" },
  ended: { text: "Chờ kiểm", cls: "warn" },
  closed: { text: "Phiên đã đóng", cls: "" },
};

/** What the plan opens next, as one line, and what it waits for. */
export function nextWave(plan: Plan): { name: string; title: string; wait: string } | null {
  const open = (t: PlanTask) => !t.done && !t.sessionId;
  const at = plan.waves.findIndex((w) => w.tasks.some(open));
  if (at < 0) return null;
  const tasks = plan.waves[at].tasks.filter(open);
  const question = tasks.flatMap((t) => waitingOn(t, plan))[0];
  const earlier = plan.waves.slice(0, at).find((w) => w.tasks.some((t) => !t.done));
  const needed = tasksOf(plan).find((t) => !t.done && tasks.some((x) => x.waitsFor.includes(t.id)));
  const wait = question ? `chờ câu ${question}` : earlier ? `chờ ${earlier.name.toLowerCase()} xong` : needed ? `chờ "${needed.title}" xong` : "sẵn sàng mở";
  return { name: plan.waves[at].name, title: tasks.map((t) => t.title).join(", "), wait };
}

export function ageText(createdAt_ms: number | null | undefined, now = Date.now()): string {
  if (typeof createdAt_ms !== "number" || !Number.isFinite(createdAt_ms)) return "—";
  const minutes = Math.max(0, Math.floor((now - createdAt_ms) / 60_000));
  if (minutes < 60) return `${minutes}p`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}g` : `${Math.floor(hours / 24)} ngày`;
}

export const openedFor = (at: number | null | undefined) =>
  ageText(at).replace(/p$/, " phút").replace(/g$/, " giờ");

export const shortDir = (s: Pick<Session, "rawCwd" | "dir">): string =>
  isScratch(s.rawCwd) ? "Thư mục nháp" : s.rawCwd?.replace(/^\/(?:home|Users)\/[^/]+\/(?:projects|work)\//, "") || s.dir;
