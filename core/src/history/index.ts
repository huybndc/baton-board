/** Chỉ mục lịch sử: SQLite (FTS5) trong batonHome(), lập nền và tăng dần theo mtime, kèm bản sao file gốc.
 *  File nguồn chỉ được đọc; bản sao nằm ở `<home>/history-snapshot/` vì Claude tự xoá transcript sau `cleanupPeriodDays`. */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { batonMeta, HISTORY_AGENTS, isEditTool, listSources, parseAntigravityStub, parseJsonl, type HistoryAgent, type HistoryRoots, type HistoryTurn, type Parsed, type SourceFile } from "./adapters.ts";

const BODY_MAX = 300_000;
const MARK_ON = "\u0001";
const MARK_OFF = "\u0002";

export interface SourceProgress {
  agent: HistoryAgent;
  partial: boolean;
  files: number;
  done: number;
  bytes: number;
  sessions: number;
  roots: string[];
}
export interface Progress {
  state: "idle" | "running";
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  sources: SourceProgress[];
}

export interface ListOptions {
  q?: string;
  agents?: string[];
  cwd?: string;
  project?: string;
  since?: number;
  edits?: boolean;
  sort?: "recent" | "relevance";
  limit?: number;
  offset?: number;
}

export interface HistoryItem {
  key: string;
  agent: HistoryAgent;
  kind: "cli" | "baton";
  sid: string;
  cwd: string | null;
  project: string | null;
  title: string | null;
  startedAt: number | null;
  updatedAt: number | null;
  turns: number;
  edits: number;
  partial: boolean;
  /** the CLI no longer has the file */
  gone: boolean;
  /** Baton holds its own copy */
  backedUp: boolean;
  snippet: string | null;
}

type Row = Record<string, any>;

/** `baton_old/core.worktrees/x`, `baton_old/core` and `Prompting/.claude/worktrees/x` belong to their parent project. */
export function projectOf(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.split("/").filter(Boolean);
  const wt = parts.findIndex((p, i) => i > 0 && (p.endsWith(".worktrees") || (p === "worktrees" && parts[i - 1] === ".claude")));
  const root = wt > 0 ? (parts[wt].endsWith(".worktrees") ? parts.slice(0, wt + 1) : parts.slice(0, wt - 1)) : parts;
  const last = root.at(-1)?.replace(/\.worktrees$/, "") ?? null;
  return last && SUBREPOS.has(last) && root.length > 1 ? root.at(-2)! : last;
}
const SUBREPOS = new Set(["core", "web", "app"]);

/** User words → an FTS5 query: every word must appear, the last one may be a prefix. */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (!words.length) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

export class HistoryIndex {
  readonly home: string;
  private roots: () => HistoryRoots;
  private db: DatabaseSync;
  private running: Promise<void> | null = null;
  private cache = new Map<string, { mtime: number; turns: HistoryTurn[] }>();
  private progress: Progress = { state: "idle", startedAt: null, finishedAt: null, error: null, sources: [] };

  constructor(opts: { home: string; roots: HistoryRoots | (() => HistoryRoots) }) {
    this.home = opts.home;
    this.roots = typeof opts.roots === "function" ? opts.roots : () => opts.roots as HistoryRoots;
    mkdirSync(this.home, { recursive: true });
    this.db = new DatabaseSync(path.join(this.home, "history.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, agent TEXT NOT NULL, kind TEXT NOT NULL, sid TEXT NOT NULL,
        cwd TEXT, project TEXT, title TEXT, started INTEGER, updated INTEGER, turns INTEGER NOT NULL DEFAULT 0, edits INTEGER NOT NULL DEFAULT 0,
        partial INTEGER NOT NULL DEFAULT 0, src TEXT NOT NULL UNIQUE, mtime INTEGER NOT NULL, size INTEGER NOT NULL, link TEXT,
        snap TEXT, snap_mtime INTEGER, snap_size INTEGER, gone INTEGER NOT NULL DEFAULT 0, empty INTEGER NOT NULL DEFAULT 0, hide INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(updated DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(title, body, tokenize='unicode61 remove_diacritics 2');`);
  }

  close(): void {
    this.db.close();
  }

  status(): Progress {
    return { ...this.progress, sources: this.progress.sources.map((s) => ({ ...s })) };
  }

  /** Start (or join) a background pass; resolves when it is finished. Never throws. */
  refresh(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.pass()
      .catch((e: unknown) => void (this.progress.error = e instanceof Error ? e.message : String(e)))
      .finally(() => {
        this.progress.state = "idle";
        this.progress.finishedAt = Date.now();
        this.running = null;
      });
    return this.running;
  }

  private snapPath(s: SourceFile): string {
    return path.join(this.home, "history-snapshot", s.agent, `${createHash("sha1").update(s.file).digest("hex").slice(0, 12)}-${path.basename(s.file)}`);
  }

  private async pass(): Promise<void> {
    const sources = listSources(this.roots());
    const rootsOf = (a: HistoryAgent): string[] => this.roots()[a];
    this.progress = {
      state: "running",
      startedAt: Date.now(),
      finishedAt: null,
      error: null,
      sources: HISTORY_AGENTS.map((agent) => ({ agent, partial: agent === "gemini" || agent === "antigravity", files: 0, done: 0, bytes: 0, sessions: 0, roots: rootsOf(agent) })),
    };
    const prog = (a: HistoryAgent): SourceProgress => this.progress.sources.find((s) => s.agent === a)!;
    const stats = new Map<SourceFile, { mtime: number; size: number }>();
    for (const s of sources) {
      try {
        const st = statSync(s.file);
        stats.set(s, { mtime: Math.floor(st.mtimeMs), size: st.size });
        if (s.kind === "cli") {
          prog(s.agent).files++;
          prog(s.agent).bytes += st.size;
        }
      } catch {
        // gone between listing and stat
      }
    }
    const seen = new Set<string>();
    const get = this.db.prepare("SELECT * FROM sessions WHERE src = ?");
    for (const [s, st] of stats) {
      seen.add(s.file);
      const row = get.get(s.file) as Row | undefined;
      const p = s.kind === "cli" ? prog(s.agent) : null;
      try {
        if (!row || row.mtime !== st.mtime || row.size !== st.size) await this.indexFile(s, st, row);
        else if (s.kind === "cli") this.snapshot(s, st, row.id);
      } catch (e) {
        this.progress.error = `${path.basename(s.file)}: ${e instanceof Error ? e.message : String(e)}`;
      }
      if (p) {
        p.done++;
        p.sessions = this.count(s.agent);
      }
      await tick();
    }
    this.sweep(seen);
    this.db.exec(`UPDATE sessions SET hide = CASE WHEN empty = 1 THEN 1 WHEN kind = 'baton' AND link IS NOT NULL AND EXISTS (SELECT 1 FROM sessions o WHERE o.kind = 'cli' AND o.agent = sessions.agent AND o.sid = sessions.link AND o.empty = 0) THEN 1 ELSE 0 END`);
    for (const a of HISTORY_AGENTS) prog(a).sessions = this.count(a);
  }

  private count(agent: HistoryAgent): number {
    return (this.db.prepare("SELECT COUNT(*) n FROM sessions WHERE agent = ? AND kind = 'cli' AND empty = 0").get(agent) as Row).n;
  }

  /** Rows whose source vanished: kept (marked gone) when a snapshot holds them, dropped otherwise. */
  private sweep(seen: Set<string>): void {
    const rows = this.db.prepare("SELECT id, src, snap FROM sessions").all() as Row[];
    for (const r of rows) {
      if (seen.has(r.src) || existsSync(r.src)) continue;
      if (r.snap && existsSync(r.snap)) this.db.prepare("UPDATE sessions SET gone = 1 WHERE id = ?").run(r.id);
      else {
        this.db.prepare("DELETE FROM fts WHERE rowid = ?").run(r.id);
        this.db.prepare("DELETE FROM sessions WHERE id = ?").run(r.id);
      }
    }
  }

  private snapshot(s: SourceFile, st: { mtime: number; size: number }, id: number): void {
    const row = this.db.prepare("SELECT snap, snap_mtime, snap_size FROM sessions WHERE id = ?").get(id) as Row;
    if (row.snap && row.snap_mtime === st.mtime && row.snap_size === st.size && existsSync(row.snap)) return;
    const to = this.snapPath(s);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(s.file, to);
    this.db.prepare("UPDATE sessions SET snap = ?, snap_mtime = ?, snap_size = ? WHERE id = ?").run(to, st.mtime, st.size, id);
  }

  private async indexFile(s: SourceFile, st: { mtime: number; size: number }, old: Row | undefined): Promise<void> {
    let parsed: Parsed;
    let agent = s.agent;
    let cwd: string | null = null;
    if (s.kind === "baton") {
      const meta = batonMeta(s.file);
      agent = meta.agent;
      parsed = await parseJsonl(s.file, "baton");
      parsed.sid = meta.id;
      parsed.cwd = meta.cwd;
      parsed.title = meta.title ?? parsed.title;
    } else if (s.agent === "antigravity") parsed = parseAntigravityStub(s.file);
    else parsed = await parseJsonl(s.file, s.agent);
    cwd = parsed.cwd ?? s.cwdHint ?? null;
    const sid = parsed.sid ?? path.basename(s.file).replace(/\.(jsonl|pb)$/, "");
    const base = `${s.kind === "baton" ? "baton" : agent}:${sid}`;
    const taken = this.db.prepare("SELECT src FROM sessions WHERE key = ?").get(base) as Row | undefined;
    const key = old?.key ?? (taken && taken.src !== s.file ? `${base}~${createHash("sha1").update(s.file).digest("hex").slice(0, 6)}` : base);
    const users = parsed.turns.filter((t) => t.role === "user").length;
    const edits = parsed.turns.filter((t) => t.role === "tool" && isEditTool(t.tool)).length;
    const body = parsed.turns
      .filter((t) => t.role !== "tool")
      .map((t) => t.text)
      .join("\n")
      .slice(0, BODY_MAX);
    const empty = parsed.turns.length === 0 && !s.partial ? 1 : 0;
    this.db.exec("BEGIN");
    try {
      const vals = [key, agent, s.kind, sid, cwd, projectOf(cwd), parsed.title, parsed.startedAt ?? st.mtime, parsed.updatedAt ?? st.mtime, users, edits, s.partial ? 1 : 0, s.file, st.mtime, st.size, parsed.link, empty];
      let id: number;
      if (old) {
        id = old.id;
        this.db.prepare("UPDATE sessions SET key=?, agent=?, kind=?, sid=?, cwd=?, project=?, title=?, started=?, updated=?, turns=?, edits=?, partial=?, src=?, mtime=?, size=?, link=?, empty=?, gone=0 WHERE id=?").run(...vals, id);
        this.db.prepare("DELETE FROM fts WHERE rowid = ?").run(id);
      } else {
        const r = this.db.prepare("INSERT INTO sessions (key, agent, kind, sid, cwd, project, title, started, updated, turns, edits, partial, src, mtime, size, link, empty) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(...vals);
        id = Number(r.lastInsertRowid);
      }
      if (!empty) this.db.prepare("INSERT INTO fts (rowid, title, body) VALUES (?, ?, ?)").run(id, parsed.title ?? "", body);
      this.db.exec("COMMIT");
      if (s.kind === "cli") this.snapshot(s, st, id);
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private item(r: Row): HistoryItem {
    return {
      key: r.key,
      agent: r.agent,
      kind: r.kind,
      sid: r.sid,
      cwd: r.cwd,
      project: r.project,
      title: r.title,
      startedAt: r.started,
      updatedAt: r.updated,
      turns: r.turns,
      edits: r.edits,
      partial: r.partial === 1,
      gone: r.gone === 1,
      backedUp: !!r.snap && r.snap_mtime === r.mtime && r.snap_size === r.size,
      snippet: typeof r.snip === "string" && r.snip ? r.snip : null,
    };
  }

  list(o: ListOptions = {}): { items: HistoryItem[]; total: number; limit: number; offset: number; query: string | null } {
    const where = ["s.hide = 0"];
    const args: (string | number)[] = [];
    const match = o.q ? ftsQuery(o.q) : null;
    if (o.agents?.length) {
      where.push(`s.agent IN (${o.agents.map(() => "?").join(",")})`);
      args.push(...o.agents);
    }
    if (o.cwd) (where.push("s.cwd = ?"), args.push(o.cwd));
    if (o.project) (where.push("s.project = ?"), args.push(o.project));
    if (o.since) (where.push("s.updated >= ?"), args.push(o.since));
    if (o.edits) where.push("s.edits > 0");
    const limit = Math.min(Math.max(Math.floor(o.limit ?? 50), 1), 200);
    const offset = Math.max(Math.floor(o.offset ?? 0), 0);
    const w = where.join(" AND ");
    if (o.q && !match) return { items: [], total: 0, limit, offset, query: o.q };
    const order = match && o.sort === "relevance" ? "bm25(fts)" : "s.updated DESC";
    const sql = match
      ? `SELECT s.*, snippet(fts, 1, '${MARK_ON}', '${MARK_OFF}', '…', 24) AS snip FROM fts JOIN sessions s ON s.id = fts.rowid WHERE fts MATCH ? AND ${w} ORDER BY ${order} LIMIT ? OFFSET ?`
      : `SELECT s.* FROM sessions s WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`;
    const cnt = match ? `SELECT COUNT(*) n FROM fts JOIN sessions s ON s.id = fts.rowid WHERE fts MATCH ? AND ${w}` : `SELECT COUNT(*) n FROM sessions s WHERE ${w}`;
    const base = match ? [match, ...args] : args;
    const rows = this.db.prepare(sql).all(...base, limit, offset) as Row[];
    const total = (this.db.prepare(cnt).get(...base) as Row).n as number;
    return { items: rows.map((r) => this.item(r)), total, limit, offset, query: o.q ?? null };
  }

  facets(): { agents: Record<string, number>; projects: { name: string; count: number }[]; sessions: number; snapshotBytes: number; edits: number } {
    const agents: Record<string, number> = Object.fromEntries(HISTORY_AGENTS.map((a) => [a, 0]));
    for (const r of this.db.prepare("SELECT agent, COUNT(*) n FROM sessions WHERE hide = 0 GROUP BY agent").all() as Row[]) agents[r.agent] = r.n;
    const projects = (this.db.prepare("SELECT project name, COUNT(*) count FROM sessions WHERE hide = 0 AND project IS NOT NULL GROUP BY project ORDER BY count DESC LIMIT 40").all() as Row[]).map((r) => ({ name: r.name as string, count: r.count as number }));
    const t = this.db.prepare("SELECT COUNT(*) n, COALESCE(SUM(snap_size),0) b, COALESCE(SUM(edits>0),0) e FROM sessions WHERE hide = 0").get() as Row;
    return { agents, projects, sessions: t.n, snapshotBytes: t.b, edits: t.e };
  }

  /** Internal lookup for resume. A backup is readable, never executable. */
  original(key: string) {
    const row = this.db.prepare("SELECT * FROM sessions WHERE key = ? AND kind = 'cli'").get(key) as Row | undefined;
    return row && existsSync(row.src) ? {item:this.item(row), file:String(row.src)} : null;
  }

  /** One page of turns, newest page by default: `before` is the index the page ends at. */
  async get(key: string, before?: number, limit = 60): Promise<{ item: HistoryItem; turns: HistoryTurn[]; start: number; total: number; from: "original" | "snapshot" } | null> {
    const r = this.db.prepare("SELECT * FROM sessions WHERE key = ?").get(key) as Row | undefined;
    if (!r) return null;
    const from = existsSync(r.src) ? "original" : r.snap && existsSync(r.snap) ? "snapshot" : null;
    if (!from) return null;
    const file = from === "original" ? r.src : r.snap;
    let hit = this.cache.get(key);
    const mtime = Math.floor(statSync(file).mtimeMs);
    if (!hit || hit.mtime !== mtime) {
      const turns = r.agent === "antigravity" && r.kind === "cli" ? [] : (await parseJsonl(file, r.kind === "baton" ? "baton" : (r.agent as HistoryAgent))).turns;
      hit = { mtime, turns };
      this.cache.set(key, hit);
      if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value as string);
    }
    const total = hit.turns.length;
    const end = Math.min(Math.max(before ?? total, 0), total);
    const start = Math.max(end - Math.min(Math.max(limit, 1), 200), 0);
    return { item: this.item(r), turns: hit.turns.slice(start, end), start, total, from };
  }

  snapshotDir(): string {
    return path.join(this.home, "history-snapshot");
  }
}
