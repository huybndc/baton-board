// Trang Lịch sử: phần thuần (không React, không fetch) để test được.
export type HistoryAgent = "claude" | "codex" | "copilot" | "gemini" | "antigravity";

export const HISTORY_AGENTS: { id: HistoryAgent; label: string; glyph: string }[] = [
  { id: "claude", label: "Claude", glyph: "C" },
  { id: "codex", label: "Codex", glyph: "X" },
  { id: "copilot", label: "Copilot", glyph: "P" },
  { id: "gemini", label: "Gemini", glyph: "G" },
  { id: "antigravity", label: "Antigravity", glyph: "A" },
];

export interface HistoryItem {
  key: string;
  agent: HistoryAgent;
  kind: "cli" | "baton";
  cwd: string | null;
  project: string | null;
  title: string | null;
  startedAt: number | null;
  updatedAt: number | null;
  turns: number;
  edits: number;
  partial: boolean;
  gone: boolean;
  backedUp: boolean;
  snippet: string | null;
}

export interface HistoryTurn {
  role: "user" | "assistant" | "tool";
  text: string;
  at: number | null;
  tool?: string;
  input?: string;
  error?: boolean;
}

export interface SourceProgress {
  agent: HistoryAgent;
  partial: boolean;
  files: number;
  done: number;
  bytes: number;
  sessions: number;
  roots: string[];
}
export interface HistoryProgress {
  state: "idle" | "running";
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  sources: SourceProgress[];
}

export interface Filters {
  q: string;
  agents: HistoryAgent[];
  project: string | null;
  days: 30 | null;
  edits: boolean;
  sort: "recent" | "relevance";
}

export const emptyFilters = (): Filters => ({ q: "", agents: [], project: null, days: null, edits: false, sort: "recent" });

export const listQuery = (f: Filters, offset = 0, limit = 50): string => {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.agents.length) p.set("agent", f.agents.join(","));
  if (f.project) p.set("project", f.project);
  if (f.days) p.set("days", String(f.days));
  if (f.edits) p.set("edits", "1");
  if (f.q.trim() && f.sort === "relevance") p.set("sort", "relevance");
  if (offset) p.set("offset", String(offset));
  p.set("limit", String(limit));
  return p.toString();
};

export const toggleAgent = (f: Filters, a: HistoryAgent): Filters => ({ ...f, agents: f.agents.includes(a) ? f.agents.filter((x) => x !== a) : [...f.agents, a] });

export interface SnippetPart {
  text: string;
  hit: boolean;
}

/** The core marks hits with \u0001 … \u0002; the text between is shown as plain text, never as HTML. */
export function splitSnippet(s: string): SnippetPart[] {
  const out: SnippetPart[] = [];
  let hit = false;
  for (const piece of s.split(/([\u0001\u0002])/)) {
    if (piece === "\u0001") hit = true;
    else if (piece === "\u0002") hit = false;
    else if (piece) out.push({ text: piece, hit });
  }
  return out;
}

const MONTH_NAMES = ["", "Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6", "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12"];
const dayStart = (t: number): number => new Date(new Date(t).getFullYear(), new Date(t).getMonth(), new Date(t).getDate()).getTime();

/** "Hôm nay", "Hôm qua", "Tuần này", then one label per month (with the year once it is not this one). */
export function dayLabel(t: number | null, now = Date.now()): string {
  if (t === null) return "Không rõ ngày";
  const d = new Date(t);
  const n = new Date(now);
  const diff = Math.round((dayStart(now) - dayStart(t)) / 86_400_000);
  if (diff <= 0) return "Hôm nay";
  if (diff === 1) return "Hôm qua";
  if (diff < 7) return "7 ngày qua";
  return d.getFullYear() === n.getFullYear() ? MONTH_NAMES[d.getMonth() + 1] : `${MONTH_NAMES[d.getMonth() + 1]} ${d.getFullYear()}`;
}

export function groupByDay<T extends { updatedAt: number | null }>(items: T[], now = Date.now()): { label: string; items: T[] }[] {
  const out: { label: string; items: T[] }[] = [];
  for (const it of items) {
    const label = dayLabel(it.updatedAt, now);
    const last = out.at(-1);
    if (last && last.label === label) last.items.push(it);
    else out.push({ label, items: [it] });
  }
  return out;
}

export function whenLabel(t: number | null, now = Date.now()): string {
  if (t === null) return "";
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (dayStart(t) === dayStart(now)) return hm;
  return `${d.getDate()}/${d.getMonth() + 1}${d.getFullYear() === new Date(now).getFullYear() ? "" : `/${d.getFullYear()}`}`;
}

export interface Badge {
  label: string;
  tone: "ok" | "warn" | "arch";
}

/** What the list says about where a session's text is kept (mockup: còn gốc / Đã sao lưu / CLI đã xoá gốc / chỉ một phần). */
export function badgesOf(i: Pick<HistoryItem, "kind" | "gone" | "backedUp" | "partial">): Badge[] {
  const out: Badge[] = [];
  if (i.partial) out.push({ label: "chỉ một phần", tone: "warn" });
  if (i.gone) out.push({ label: "CLI đã xoá gốc", tone: "warn" });
  if (i.backedUp) out.push({ label: "Đã sao lưu", tone: "arch" });
  else if (!i.gone && i.kind === "cli" && !i.partial) out.push({ label: "còn gốc", tone: "ok" });
  return out;
}

export const agentLabel = (a: HistoryAgent): string => HISTORY_AGENTS.find((x) => x.id === a)?.label ?? a;

export const turnsLabel = (n: number): string => `${n} lượt`;

export function spanLabel(a: number | null, b: number | null): string | null {
  if (a === null || b === null || b <= a) return null;
  const min = Math.round((b - a) / 60_000);
  if (min < 1) return null;
  if (min < 60) return `${min} phút`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} giờ` : `${Math.floor(h / 24)} ngày`;
}

export type TurnBlock = { k: "user"; text: string } | { k: "assistant"; text: string } | { k: "tools"; tools: HistoryTurn[]; edits: number };

const EDIT = /^(edit|write|multiedit|notebookedit|apply_patch|str_replace|create|replace|write_file)/i;

/** Runs of tool calls fold into one chip ("Đã chạy 14 lệnh - sửa 5 tệp"), like the dialog. */
export function blocksOf(turns: HistoryTurn[]): TurnBlock[] {
  const out: TurnBlock[] = [];
  for (const t of turns) {
    if (t.role === "tool") {
      const last = out.at(-1);
      if (last?.k === "tools") {
        last.tools.push(t);
        if (EDIT.test(t.tool ?? "")) last.edits++;
      } else out.push({ k: "tools", tools: [t], edits: EDIT.test(t.tool ?? "") ? 1 : 0 });
    } else out.push({ k: t.role, text: t.text });
  }
  return out;
}

export const toolsLabel = (b: Extract<TurnBlock, { k: "tools" }>): string => `Đã chạy ${b.tools.length} lệnh${b.edits ? ` - sửa ${b.edits} tệp` : ""}`;

export const MB = 1024 * 1024;
export const sizeLabel = (n: number): string => (n >= 1024 * MB ? `${(n / (1024 * MB)).toFixed(1).replace(".", ",")} GB` : n >= MB ? `${Math.round(n / MB)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The first-import screen: every source with how far it got. */
export function importRows(p: HistoryProgress): { agent: HistoryAgent; pct: number; label: string; tone: "ok" | "warn" | "plain" | "wait"; root: string; bytes: number }[] {
  return p.sources.map((s) => {
    const pct = s.files === 0 ? (p.state === "running" ? 0 : 100) : Math.round((s.done / s.files) * 100);
    const finished = s.files > 0 && s.done >= s.files;
    const label = s.partial && (finished || s.files === 0) ? (s.agent === "antigravity" ? "chỉ liệt kê" : `${s.sessions} một phần`) : finished ? `${s.sessions} xong` : s.files === 0 ? "không có" : `${s.done}/${s.files}`;
    return { agent: s.agent, pct, label, tone: s.partial && finished ? "warn" : finished ? "ok" : s.files === 0 ? "wait" : "plain", root: s.roots[0] ?? "", bytes: s.bytes };
  });
}

export const importSummary = (p: HistoryProgress): string => `Đang nhập - ${p.sources.filter((s) => s.files > 0 && s.done >= s.files).length} / ${p.sources.filter((s) => s.files > 0).length} nguồn`;

export const CLEANUP_HINT = '"cleanupPeriodDays": 3650';
