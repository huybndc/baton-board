// What the board shows of core's conductor (GET /api/conductor): the sidebar's conductor chips and
// the "Chờ bạn nhận" card. Type-only imports apart from mindMap: the tests load this straight into node.
import { headName, parentId, sessionId } from "./opener.ts";
import type { Session, SessionStatus } from "../fixtures/data";
import { headIds, inside } from "./mindMap.ts";
import type { PlanRow } from "./sessionGroups";

export interface BoardItem {
  sessionId: string;
  title: string;
  taskId: string | null;
  status: "running" | "checking" | "passed" | "needs_huy";
  round: number;
  note: string;
  accept: { doneWhen: string[] };
  checks: { name: string; ok: boolean; seconds: number }[];
  evidence: { file: string; ok: boolean }[];
  verdict: { pass: boolean; criteria: { item: string; pass: boolean; evidence: string }[]; notVerified: string[] } | { error: string } | null;
  dirty: string[];
}
export interface Board {
  head: string;
  /** Current owner from core metadata, including closed sessions. Source head remains the decision id. */
  ownerHead?: string;
  state: "working" | "ready" | "accepted" | "returned" | "skipped";
  skippedHistory?: { at: number; items: Board["items"] }[];
  items: Record<string, BoardItem>;
  updatedAt_ms?: number;
}

export interface SideRow {
  session: Session;
  /** 0: opened by the conductor; 1: by one of its leads */
  depth: number;
  tag: string;
  tone: "warn" | "bad" | "quota" | "info" | "good" | "mute";
}
export interface Chip {
  id: string;
  title: string;
  head: Session | null;
  rows: SideRow[];
  /** judged as passed: folded into one line */
  done: SideRow[];
  running: number;
  waiting: number;
  passed: number;
  total: number;
  sessions: number;
}

const STATUS_TAG: Record<SessionStatus, [string, SideRow["tone"]]> = {
  review: ["duyệt", "warn"],
  interrupted: ["gián đoạn", "warn"],
  quota: ["quota", "quota"],
  error: ["lỗi", "bad"],
  running: ["live", "info"],
  idle: ["xong", "mute"],
  standby: ["xong", "mute"],
};
const NEEDS: SessionStatus[] = ["review", "interrupted", "quota", "error"];

export function statusTag(status: SessionStatus): [string, SideRow["tone"]] {
  return STATUS_TAG[status];
}

function rowOf(session: Session, depth: number, item: BoardItem | undefined): SideRow {
  let [tag, tone] = statusTag(session.status);
  if (!NEEDS.includes(session.status)) {
    if (item?.status === "needs_huy") [tag, tone] = ["hỏng", "bad"];
    else if (item?.status === "checking") [tag, tone] = ["đang kiểm", "info"];
    else if (item?.status === "passed") [tag, tone] = ["xong", "good"];
  }
  return { session, depth, tag, tone };
}

const waits = (r: SideRow): boolean => NEEDS.includes(r.session.status) || r.tag === "hỏng";

/** The sidebar: pinned sessions as before, then one chip per conductor, then the loose sessions. */
export function sideTree(ordered: Session[], plans: PlanRow[], boards: Board[], pinnedIds: string[], view: "sidebar" | "detail" = "sidebar"): { pinned: Session[]; chips: Chip[]; loose: Session[] } {
  const pinned = ordered.filter((s) => pinnedIds.includes(s.uid));
  const ownerOf = (b: Board): string => (b.ownerHead ? sessionId(b.ownerHead) : sessionId(b.head));
  const ids = [
    ...new Set([
      ...headIds(ordered, plans),
      ...boards
        .filter((b) => b.state !== "accepted" && b.state !== "skipped")
        .map(ownerOf)
        .filter((owner) => !ordered.some((s) => sessionId(s.uid) === owner && parentId(s))),
    ]),
  ];
  const chips: Chip[] = [];
  const grouped = new Set<string>();
  for (const id of ids) {
    if (ordered.some(s => sessionId(s.uid) === id && s.handedOffTo)) continue;
    const head = ordered.find((s) => sessionId(s.uid) === id) ?? null;
    const under = ordered.filter((s) => sessionId(s.uid) !== id && inside(s, id, ordered));
    if (!head && under.length === 0) continue;
    // A hidden group still owns its rows; they must not reappear as loose sessions.
    grouped.add(id);
    for (const s of under) grouped.add(sessionId(s.uid));
    if (view === "sidebar" && (!head || head.ended) && !under.some(s => !s.ended)) continue;
    // a level-2 lead's workers are judged on the lead's own board, including closed child boards owned by this head
    const mine = boards.filter((b) => ownerOf(b) === id || sessionId(b.head) === id || under.some((s) => sessionId(s.uid) === sessionId(b.head)));
    const items = mine.flatMap((b) => Object.values(b.items));
    const plan = plans.find((p) => p.id === id)?.plan ?? null;
    const itemOf = new Map(items.map((i) => [i.sessionId, i]));

    const rows: SideRow[] = [];
    const walk = (parent: string, depth: number): void => {
      for (const s of under.filter((x) => parentId(x) === parent)) {
        if (!pinnedIds.includes(s.uid)) rows.push(rowOf(s, Math.min(depth, 1), itemOf.get(sessionId(s.uid))));
        walk(sessionId(s.uid), depth + 1);
      }
    };
    walk(id, 0);
    // needs first, but a worker stays under its lead
    const blocks: SideRow[][] = [];
    for (const r of rows) {
      if (r.depth === 0 || blocks.length === 0) blocks.push([r]);
      else blocks[blocks.length - 1].push(r);
    }
    const rank = (b: SideRow[]) => (b.some(waits) ? 0 : b.some((r) => r.session.status === "running") ? 1 : 2);
    const sorted = blocks.sort((a, b) => rank(a) - rank(b)).flat();
    const folded = (r: SideRow) => r.tone === "good" && !sorted.some((x) => parentId(x.session) === sessionId(r.session.uid));

    const tasks = plan ? plan.waves.flatMap((w) => w.tasks) : [];
    const unseen = tasks.filter((t) => !items.some((i) => (i.taskId !== null && i.taskId === t.id) || i.sessionId === t.sessionId));
    const asked = under.filter((s) => NEEDS.includes(s.status));
    // failures inside a packed or already-accepted report are settled by taking/returning that report;
    // on an active working board, only still-open failed child sessions wait for Huy
    const open = mine.filter((b) => b.state === "working").flatMap((b) => Object.values(b.items));
    const failed = open.filter(
      (i) => i.status === "needs_huy" && under.some((s) => sessionId(s.uid) === i.sessionId) && !asked.some((s) => sessionId(s.uid) === i.sessionId),
    );
    const questions = plan ? plan.decisions.filter((d) => d.answer === null).length : 0;
    chips.push({
      id,
      title: (head?.role === "head" ? head.summary : headName(id, ordered)) ?? plan?.title ?? head?.summary ?? `Nhạc trưởng ${id.slice(0, 8)}`,
      head,
      rows: sorted.filter((r) => !folded(r)),
      done: sorted.filter(folded),
      running: under.filter((s) => s.status === "running").length,
      waiting: asked.length + failed.length + questions + mine.filter((b) => b.state === "ready").length,
      passed: items.filter((i) => i.status === "passed").length + unseen.filter((t) => t.done).length,
      total: items.length + unseen.length,
      sessions: under.length,
    });
  }
  chips.sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || Number(b.running > 0) - Number(a.running > 0));
  return { pinned, chips, loose: ordered.filter((s) => !grouped.has(sessionId(s.uid)) && !pinnedIds.includes(s.uid)) };
}

export function chipSubtitle(c: Pick<Chip, "waiting" | "running" | "sessions">): { waiting: string | null; detail: string | null } {
  const waiting = c.waiting > 0 ? `${c.waiting} chờ bạn` : null;
  const detail = c.running > 0 ? `${c.running} chạy` : waiting ? null : `${c.sessions} phiên`;
  return { waiting, detail };
}

export interface OpenChoice {
  open: boolean;
  /** how much was waiting when Huy chose */
  waiting: number;
}

/** Closed unless something waits or the open session is inside; Huy's choice holds until more waits. */
export function isOpen(choice: OpenChoice | undefined, waiting: number, holdsActive: boolean): boolean {
  if (!choice) return waiting > 0 || holdsActive;
  return waiting > choice.waiting ? true : choice.open;
}

export interface Card {
  head: string;
  title: string;
  summary: string;
  rows: { id: string; title: string; ok: boolean; proof: string }[];
  unverified: string[];
}

export function cardOf(board: Board, title: string): Card {
  const items = Object.values(board.items).sort((a, b) => Number(a.status === "passed") - Number(b.status === "passed"));
  const passed = items.filter((i) => i.status === "passed").length;
  const unverified: string[] = [];
  const rows = items.map((i) => {
    const judged = i.verdict && !("error" in i.verdict) ? i.verdict : null;
    const proof = [
      ...(judged ? judged.criteria.map((c) => `${c.item}: ${c.pass ? "đạt" : "hỏng"}, ${c.evidence}`) : []),
      ...i.checks.map((c) => `${c.name} ${c.ok ? "xanh" : "đỏ"} (${c.seconds}s)`),
      ...i.evidence.map((e) => `${e.file}: ${e.ok ? "có" : "thiếu"}`),
      ...(i.note ? [i.note] : []),
    ].join("; ");
    return { id: i.sessionId, title: i.title, ok: i.status === "passed", proof: proof || "không có" };
  });
  // the same order every time, whatever the rows are sorted by
  for (const i of Object.values(board.items)) {
    if (i.verdict && !("error" in i.verdict)) unverified.push(...i.verdict.notVerified.map((v) => `${i.title}: ${v}`));
    else unverified.push(...i.accept.doneWhen.map((d) => `${i.title}: "${d}" chưa có ai chấm riêng`));
    for (const proof of i.evidence) if (!proof.ok) unverified.push(`${i.title}: thiếu ${proof.file}`);
    if (i.dirty.length) unverified.push(`${i.title}: còn ${i.dirty.length} file chưa commit`);
  }
  return { head: board.head, title, summary: `${passed}/${items.length} việc đạt${passed < items.length ? `, ${items.length - passed} hỏng` : ""}`, rows, unverified };
}

/** Use ids and recorded transfers, including archived rows; never infer a successor by display name. */
export function reportOwner(source: string, all: Session[], handoffs: Record<string, string | undefined> = {}): string {
  const byId = new Map(all.map(s => [sessionId(s.uid), s]));
  const start = sessionId(source);
  let id = start;
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    const row = byId.get(id);
    const movedParents = new Set(all.filter(s => s.originalOpenedBy?.sessionId === id && s.openedBy?.sessionId && s.openedBy.sessionId !== id).map(s => s.openedBy!.sessionId!));
    const moved = handoffs[id] ?? row?.handedOffTo ?? (movedParents.size === 1 ? [...movedParents][0] : undefined);
    const next = moved ?? (row ? parentId(row) : null);
    if (!next) return id;
    id = sessionId(next);
  }
  return start;
}

/** Preserve board ids for decisions; only their display owner changes. */
export function reportGroups(boards: Board[], all: Session[], states: Board["state"][] = ["ready"], handoffs: Record<string, string | undefined> = {}): { head: string; boards: Board[] }[] {
  const groups = new Map<string, Board[]>();
  const seen = new Set<string>();
  for (const b of boards) {
    if (!states.includes(b.state) || seen.has(sessionId(b.head))) continue;
    seen.add(sessionId(b.head));
    const head = b.ownerHead ? sessionId(b.ownerHead) : reportOwner(b.head, all, handoffs);
    const mine = groups.get(head) ?? [];
    mine.push(b); groups.set(head, mine);
  }
  return [...groups].map(([head, boards]) => ({head, boards}));
}

export function reportIssue(item: BoardItem): string {
  const missing = item.evidence.some(e => !e.ok);
  if (item.verdict && 'error' in item.verdict) return 'Chưa kiểm đủ';
  const failed = item.checks.some(c => !c.ok) || (item.verdict !== null && !('error' in item.verdict) && !item.verdict.pass);
  if (missing && failed) return 'Thiếu bằng chứng và nội dung chưa đạt';
  if (missing) return 'Thiếu file bằng chứng';
  if (failed) return 'Nội dung chưa đạt';
  return item.status === 'passed' ? 'Đạt' : 'Chưa kiểm đủ';
}

export type ReportActionOption = {
  id: "fix" | "skip" | "custom";
  label: string;
  desc: string;
  primary?: boolean;
  note?: string;
};

export type ReportBrief = {
  reasons: string[];
  options: ReportActionOption[];
};

function clipLine(s: string, max = 128): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + "…";
}

function splitPoints(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  const parts = clean.split(/(?=\(\d+\)\s+)/).map((p) => p.replace(/^\(\d+\)\s*/, "").trim()).filter(Boolean);
  if (parts.length >= 2) return parts.filter((p) => !/^FAIL\b/i.test(p) || p.length > 24).map((p) => clipLine(p));
  const first = clean.split(/(?<=[.!?])\s+/)[0] ?? clean;
  return first ? [clipLine(first)] : [];
}

/** Distill failing items of a board into short concrete bullets + 1-click action options. */
export function summarizeBoardIssues(board: Board): ReportBrief {
  const reasons: string[] = [];
  const push = (line: string) => {
    const c = clipLine(line);
    if (c && !reasons.includes(c) && reasons.length < 5) reasons.push(c);
  };
  let missingOnly = true;
  for (const item of Object.values(board.items)) {
    if (reportIssue(item) === "Đạt") continue;
    for (const c of item.checks) {
      if (!c.ok) {
        missingOnly = false;
        push(`Lệnh "${c.name}" bị lỗi ở mục ${item.title}`);
      }
    }
    if (item.verdict && "error" in item.verdict) {
      missingOnly = false;
      push(`Không đọc được kết luận kiểm tra (${item.verdict.error})`);
    } else if (item.verdict && !item.verdict.pass) {
      missingOnly = false;
      for (const c of item.verdict.criteria) {
        if (!c.pass) for (const pt of splitPoints(c.evidence || c.item)) push(pt);
      }
      for (const nv of item.verdict.notVerified) push(`Chưa kiểm được: ${nv}`);
    }
    const missingFiles = item.evidence.filter((e) => !e.ok).map((e) => e.file.split(/[/\\]/).pop() || e.file);
    if (missingFiles.length) push(`Thiếu bằng chứng hợp lệ: ${missingFiles.slice(0, 3).join(", ")}${missingFiles.length > 3 ? ` (+${missingFiles.length - 3})` : ""}`);
  }
  if (reasons.length === 0) push("Có mục chưa kiểm đủ điều kiện nghiệm thu");

  const returnNote = `Xử lý các điểm chưa đạt sau:\n${reasons.map((r) => `- ${r}`).join("\n")}`;
  const fixLabel = missingOnly
    ? "1. Gửi bổ sung bằng chứng"
    : `1. Gửi sửa ${reasons.length} mục chưa đạt`;
  const options: ReportActionOption[] = [
    { id: "fix", label: fixLabel, desc: "Tự gửi kèm danh sách lý do về nhạc trưởng", primary: true, note: returnNote },
    { id: "skip", label: "2. Bỏ qua lần này", desc: "Chấp nhận hiện trạng và chuyển xuống lịch sử" },
    { id: "custom", label: "3. Nhập ghi chú riêng…", desc: "Dặn thêm yêu cầu khác cho nhạc trưởng" },
  ];
  return { reasons, options };
}
