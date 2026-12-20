/** Lịch sử gộp mọi agent: GET /api/history, /api/history/status, /api/history/:key, POST /api/history/refresh.
 *  Chỉ đọc lịch sử của các CLI; lập chỉ mục chạy nền, không chặn server. */
import { statSync } from "node:fs";
import path from "node:path";
import { ChatHttpError } from "./chatRoutes.ts";
import { defaultHome, batonHome } from "./paths.ts";
import { loadPolicy } from "./policy.ts";
import { nativeFile } from "./terminalTurns.ts";
import { DEFAULT_ACCOUNT } from "./accounts.ts";
import { chatDir } from "./chat.ts";
import { HISTORY_AGENTS, claudeCleanupDays, listSources, parseJsonl, type HistoryAgent, type HistoryRoots, type HistoryTurn } from "./history/adapters.ts";
import { HistoryIndex } from "./history/index.ts";
import type { Page, Row, Turn } from "./transcript.ts";

const RESCAN_MS = 60_000;
/** Claude Code deletes transcripts after this many days unless `cleanupPeriodDays` says otherwise. */
const CLAUDE_DEFAULT_DAYS = 30;

const uniq = (xs: string[]): string[] => [...new Set(xs.map((x) => path.resolve(x)))];

/** Each agent's own folder plus the login folders of its Baton accounts; `BATON_HISTORY_ROOTS` (JSON) overrides any list. */
export function defaultRoots(): HistoryRoots {
  let homes: Record<string, string[]> = {};
  try {
    const { logins } = loadPolicy();
    homes = Object.fromEntries(Object.entries(logins).map(([a, ls]) => [a, ls.flatMap((l) => (l.home ? [l.home] : []))]));
  } catch {
    // an unreadable policy file must not hide the agents' own history
  }
  const own = (a: "claude" | "codex" | "copilot" | "antigravity"): string[] => uniq([defaultHome(a), ...(homes[a] ?? [])]);
  const roots: HistoryRoots = { claude: own("claude"), codex: own("codex"), copilot: own("copilot"), gemini: own("antigravity"), antigravity: own("antigravity"), baton: [chatDir()] };
  const raw = process.env.BATON_HISTORY_ROOTS;
  if (raw) {
    try {
      const o = JSON.parse(raw) as Partial<HistoryRoots>;
      for (const a of [...HISTORY_AGENTS, "baton"] as const) if (Array.isArray(o[a])) roots[a] = o[a]!.map(String);
    } catch {
      // keep the defaults
    }
  }
  return roots;
}

let index: HistoryIndex | null = null;
let roots: (() => HistoryRoots) | null = null;

const idx = (): HistoryIndex => (index ??= new HistoryIndex({ home: batonHome(), roots: roots ?? defaultRoots }));

/** Tests point the index at fake folders and a fake home. */
export function configureHistory(r: HistoryRoots | null): void {
  index?.close();
  index = null;
  roots = r ? () => r : null;
}

/** Kick the background pass if the last one is old; the request itself never waits for it. */
export function startHistory(): void {
  const s = idx().status();
  if (s.state === "idle" && (s.finishedAt === null || Date.now() - s.finishedAt > RESCAN_MS)) void idx().refresh();
}

export const waitHistory = (): Promise<void> => idx().refresh();

function cleanup(): { days: number | null; effective: number; short: boolean } {
  const days = claudeCleanupDays(defaultHome("claude"));
  const effective = days ?? CLAUDE_DEFAULT_DAYS;
  return { days, effective, short: effective < 365 };
}

const int = (v: string | null): number | undefined => {
  if (v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const liveCache = new Map<string, { mtime: number; cwd: string | null; startedAt: number | null; title: string | null; turns: HistoryTurn[] }>();
const LIVE_AGENTS: HistoryAgent[] = ["claude", "codex", "copilot", "gemini"];

/** Tầng 1: the transcript a terminal session is writing right now, read from the CLI's own file.
 *  Newest file of that agent, in that folder, touched since the session started. */
export async function liveTranscript(agent: string, cwd: string, since: number, limit = 200, nativeId?: string): Promise<unknown> {
  if (agent === "antigravity") return { found: false, supported: false };
  if (!(LIVE_AGENTS as string[]).includes(agent)) throw new ChatHttpError(400, "bad agent");
  const want = path.resolve(cwd);
  const r = (roots ?? defaultRoots)();
  const cands = listSources({ ...r, baton: [] })
    .filter((s) => s.agent === agent && s.kind === "cli")
    .filter(s => !nativeId || (agent === "codex" ? s.file.endsWith(`-${nativeId}.jsonl`) : path.basename(path.dirname(s.file)) === nativeId))
    .flatMap((s) => {
      try {
        const mtime = Math.floor(statSync(s.file).mtimeMs);
        return nativeId || mtime >= since ? [{ s, mtime }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 8);
  const hits: { s: (typeof cands)[number]["s"]; mtime: number; hit: NonNullable<ReturnType<typeof liveCache.get>> }[] = [];
  for (const { s, mtime } of cands) {
    let hit = liveCache.get(s.file);
    if (!hit || hit.mtime !== mtime) {
      const p = await parseJsonl(s.file, s.agent);
      hit = { mtime, cwd: p.cwd ?? s.cwdHint ?? null, startedAt: p.startedAt, title: p.title, turns: p.turns };
      liveCache.set(s.file, hit);
      if (liveCache.size > 16) liveCache.delete(liveCache.keys().next().value as string);
    }
    if (hit.cwd && path.resolve(hit.cwd) === want) hits.push({ s, mtime, hit });
  }
  // Two terminals of one agent in one folder: the file that started nearest the session is its own.
  const gap = (t: number | null): number => (t === null ? Infinity : Math.abs(t - since));
  const best = hits.sort((a, b) => gap(a.hit.startedAt) - gap(b.hit.startedAt))[0];
  if (!best) return { found: false, supported: true };
  const { s, mtime, hit } = best;
  const total = hit.turns.length;
  return { found: true, supported: true, partial: s.partial, title: hit.title, updatedAt: mtime, total, turns: hit.turns.slice(Math.max(total - Math.max(1, limit), 0)) };
}

const PAGE_TURNS = 30;

/** The same shape `/api/transcript/view` gives Claude, so a Codex/Copilot terminal gets the chat tab too. */
export async function liveTranscriptPage(agent: string, cwd: string, since: number, older: string | null, nativeId?: string): Promise<Page> {
  const got = (await liveTranscript(agent, cwd, since, 100_000, nativeId)) as { found: boolean; supported: boolean; turns?: HistoryTurn[] };
  if (!got.supported) return { view: { status: "not-supported" }, older: null };
  if (!got.found || !got.turns) return { view: { status: "none" }, older: null };
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const t of got.turns) {
    const at = t.at === null ? null : new Date(t.at).toISOString();
    const row: Row = t.role === "tool" ? { kind: "tool", text: `${t.tool ?? "tool"} ${t.input ?? ""}`.trim(), call: true } : { kind: t.role, text: t.text };
    if (t.role === "user" || !cur) turns.push((cur = { at, rows: [] }));
    cur.rows.push(row);
  }
  const end = older !== null && /^\d+$/.test(older) ? Math.min(Number(older), turns.length) : turns.length;
  const start = Math.max(0, end - PAGE_TURNS);
  return { view: { status: "ok", turns: turns.slice(start, end), truncated: start > 0 }, older: start > 0 ? String(start) : null };
}

/** Resolve a server-side key, never a client-provided path, account or CLI argument. */
export function historyResume(key: string) {
  const source = idx().original(key);
  if (!source) return null;
  const {agent, sid, cwd, title} = source.item;
  if (agent === "gemini" || agent === "antigravity" || !cwd || !path.isAbsolute(cwd) ||
      !statSync(cwd, {throwIfNoEntry:false})?.isDirectory() ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sid)) return null;
  for (const login of loadPolicy().logins[agent]) {
    const dialog = {nativeId:sid, home:login.home, mode:"auto"};
    if (nativeFile({agent,cwd,...dialog}) === source.file)
      return {agent,cwd,account:login.accountId ?? DEFAULT_ACCOUNT,title,dialog};
  }
  return null;
}

/** undefined means "not mine". */
export async function historyRoute(m: string, p: string, query: URLSearchParams): Promise<unknown> {
  if (p !== "/api/history" && !p.startsWith("/api/history/")) return undefined;
  const h = idx();
  if (m === "POST" && p === "/api/history/refresh") {
    startHistory();
    return { ok: true, status: h.status() };
  }
  if (m !== "GET") throw new ChatHttpError(405, "method not allowed");
  startHistory();
  if (p === "/api/history/live") return liveTranscript(query.get("agent") ?? "", query.get("cwd") ?? "/", int(query.get("since")) ?? 0, int(query.get("limit")) ?? 200);
  if (p === "/api/history/status") return { progress: h.status(), ...h.facets(), cleanup: cleanup() };
  if (p === "/api/history") {
    const agents = (query.get("agent") ?? "").split(",").filter((a) => (HISTORY_AGENTS as string[]).includes(a));
    const days = int(query.get("days"));
    return h.list({
      q: query.get("q") ?? undefined,
      agents: agents.length ? agents : undefined,
      cwd: query.get("cwd") ?? undefined,
      project: query.get("project") ?? undefined,
      since: days ? Date.now() - days * 86_400_000 : undefined,
      edits: query.get("edits") === "1",
      sort: query.get("sort") === "relevance" ? "relevance" : "recent",
      limit: int(query.get("limit")),
      offset: int(query.get("offset")),
    });
  }
  const hit = /^\/api\/history\/([^/]+)$/.exec(p);
  if (!hit) throw new ChatHttpError(404, "not found");
  let key: string;
  try {
    key = decodeURIComponent(hit[1]);
  } catch {
    throw new ChatHttpError(400, "bad key");
  }
  const got = await h.get(key, int(query.get("before")), int(query.get("limit")) ?? 60);
  if (!got) throw new ChatHttpError(404, "no such history entry");
  const resumable = !!historyResume(key);
  return { ...got, resumable };
}
