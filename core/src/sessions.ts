import { dialogFallbackReason } from "./drivers.ts";
import { captureTurn, dropCheckpoints } from "./checkpoints.ts";
import { boardChanged } from "./events.ts";
import { observeIncident, quotaReplies } from "./quotaWatch.ts";
// What the core remembers about sessions it started (tmux knows the rest), plus starting,
// listing and closing them. One small JSON file; losing it only loses titles and prompts.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { restorePlan, retirePlan } from "./plans.ts";
import path from "node:path";
import { loginEnv, type Login } from "./accounts.ts";
import { agentArgv, agentPath, dialogResumeArgv, isAgent, resolveBin, resolveSessionModelEffort, type Agent, type Effort } from "./agents.ts";
import { batonHome, sessionOrderFile, sessionsFile } from "./paths.ts";
import { recordQuotaHit } from "./quotaHits.ts";
import { MIN_ARCHIVE_MINUTES, agentStatus, findLogin, loadPolicy, pickLogin, type AutoPickRecord, type Skip } from "./policy.ts";
import { parseActivity, parseChoiceBox, type Activity, type ChoiceBox } from "./prompt.ts";
import { sessionChanges } from "./changes.ts";
import { readChatLog } from "./chat.ts";
import { progress, reportedState, type Progress } from "./stall.ts";
import { classifyScreen, cleanLines, stateOf, stripAnsi, type Attention, type ScreenStatus, type SessionState } from "./screen.ts";
import * as tmux from "./tmux.ts";
import { claudeLastTurn } from "./transcript.ts";
import { agySettingsFile, trustAgyFolders, trustAgyWorktree } from "./trust.ts";

export interface QuotaStopped {
  at_ms: number;
  resetsAt_sec: number | null;
  accountKey?: string | null;
}

/** Who opened a session, so it can be traced when many agents run at once. */
export interface OpenedBy {
  agent: string;
  /** the caller's own session id */
  sessionId?: string;
  note?: string;
  /** what the board calls the group this caller leads */
  name?: string;
}

export interface Meta {
  fallbackReason?: string;
  launch?: { model: string | null; effort: Effort | null; mcp: string[] | null };
  dialog?: { id?: string; nativeId: string; offset?: number };
  agent: string;
  cwd: string;
  prompt: string;
  createdAt_ms: number;
  worktree?: Worktree | null;
  /** the account the session runs on; null or absent: the agent's own login */
  accountId?: string | null;
  /** that account's login folder, kept so the session can be read after the account is removed */
  home?: string | null;
  /** a name Huy can read at a glance; absent: built from the project and the prompt */
  title?: string | null;
  /** absent or null: the caller did not sign */
  openedBy?: OpenedBy | null;
  originalOpenedBy?: OpenedBy | null;
  handedOffTo?: string;
  role?: "head" | "review";
  /** 1 = đầu não, 2 = trưởng việc, 3 = worker; absent on sessions opened before levels */
  level?: number;
  /** set when the user (or idle auto-archive) tucked a finished session out of the active board */
  archivedAt_ms?: number | null;
  /** when Huy last brought it back from the archive; idle auto-archive counts from here */
  restoredAt_ms?: number;
  /** First observation of this uninterrupted idle period. */
  idleSince_ms?: number;
  /** remembered when the session stopped on quota, kept until it runs again */
  quotaStopped?: QuotaStopped | null;
  quotaWatch?: { at_ms:number; accountKey:string; reset:number|null; replies:number };
  /** True only for a dialog opened with an explicit agent and account. */
  namedAccount?: boolean;
  /** why Baton chose this agent when the caller named none */
  autoPick?: AutoPickRecord | null;
  /** the agent stopped running: when Baton saw it and why, when that is known */
  ended?: Ended | null;
}

export type EndCause = "agent-exited" | "tmux-gone" | "closed";
export interface Ended {
  /** when the agent stopped; null when only the missing tmux session was seen */
  at_ms: number | null;
  cause: EndCause;
  exitStatus?: number | null;
  /** who closed it, for cause "closed" */
  by?: string | null;
  detectedAt_ms: number;
}

const canAutoArchive = (m: Meta | undefined): boolean => m?.level !== undefined && m.level >= 2 && m.role !== "head";
const isArchivedMeta = (m: Meta | undefined): boolean => typeof m?.archivedAt_ms === "number" && Number.isFinite(m.archivedAt_ms) && m.archivedAt_ms > 0;

export interface Worktree {
  path: string;
  branch: string;
  /** the commit the branch was forked from (absent on sessions started by an older core) */
  base?: string;
}

export function readMeta(file = sessionsFile()): Record<string, Meta> {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, Meta>) : {};
  } catch {
    return {};
  }
}

export function writeMeta(all: Record<string, Meta>, file = sessionsFile()): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 1));
  renameSync(tmp, file);
}

export interface Row {
  fallbackReason?: string;
  id: string;
  agent: string | null;
  openedBy?: OpenedBy | null;
  originalOpenedBy?: OpenedBy | null;
  handedOffTo?: string;
  role?: "head" | "review";
  /** 1–3, see MAX_LEVEL; null for sessions opened before levels */
  level?: number | null;
  accountId: string | null;
  cwd: string | null;
  title: string;
  state: SessionState;
  status?: SessionState | "co-the-treo";
  onScreen: boolean;
  unplaced: boolean;
  idleSeconds: number | null;
  createdAt_ms: number | null;
  activityAt_ms: number;
  pinIndex: number | null;
  live: boolean;
  /** set when the agent is no longer running (live: false) */
  ended?: Ended | null;
  attention: Attention;
  quotaResetsAt_sec?: number | null;
  interactiveMenu: boolean;
  archived: boolean;
  archivedAt_ms: number | null;
  tail: string[];
  /** The choice box on screen, when it could be read in full. */
  prompt?: ChoiceBox | null;
  activity?: Activity;
}

export function readSessionOrder(file = sessionOrderFile()): string[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === "string" && item && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeSessionOrder(order: readonly string[], file = sessionOrderFile()): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (typeof id === "string" && id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(clean, null, 1));
  renameSync(tmp, file);
  return clean;
}

function removeFromSessionOrder(id: string): void {
  const cur = readSessionOrder();
  if (cur.includes(id)) writeSessionOrder(cur.filter((x) => x !== id));
}

export function archivedIds(file = sessionsFile()): Set<string> {
  const out = new Set<string>();
  for (const [id, m] of Object.entries(readMeta(file))) {
    if (isArchivedMeta(m)) out.add(id);
  }
  return out;
}

export interface AccountQuotaHint {
  key: string | null;
  overThreshold: boolean;
  resetsAt_sec: number | null;
}

/** Pure state transition for quota-stopped sessions: sticks until the session runs again. */
export function resolveQuotaAttention(
  st: Pick<ScreenStatus, "attention" | "busy" | "interrupted" | "quotaResetsAt_sec">,
  prevStopped: QuotaStopped | null | undefined,
  account: AccountQuotaHint,
  now_ms = Date.now(),
): { attention: Attention; quotaResetsAt_sec: number | null; nextStopped: QuotaStopped | null } {
  if (st.busy || st.attention === "approval") {
    return { attention: st.attention, quotaResetsAt_sec: null, nextStopped: null };
  }
  if (st.attention === "quota") {
    const resetsAt = st.quotaResetsAt_sec ?? account.resetsAt_sec ?? prevStopped?.resetsAt_sec ?? null;
    return {
      attention: "quota",
      quotaResetsAt_sec: resetsAt,
      nextStopped: { at_ms: prevStopped?.at_ms ?? now_ms, resetsAt_sec: resetsAt, accountKey: account.key },
    };
  }
  if (st.attention === null && st.interrupted && account.overThreshold) {
    const resetsAt = account.resetsAt_sec ?? prevStopped?.resetsAt_sec ?? null;
    return {
      attention: "quota",
      quotaResetsAt_sec: resetsAt,
      nextStopped: { at_ms: prevStopped?.at_ms ?? now_ms, resetsAt_sec: resetsAt, accountKey: account.key },
    };
  }
  if (st.attention === null && prevStopped) {
    return {
      attention: "quota",
      quotaResetsAt_sec: prevStopped.resetsAt_sec ?? account.resetsAt_sec ?? null,
      nextStopped: prevStopped,
    };
  }
  return { attention: st.attention, quotaResetsAt_sec: null, nextStopped: prevStopped ?? null };
}

function sameQuotaStopped(a: QuotaStopped | null | undefined, b: QuotaStopped | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.at_ms === b.at_ms && a.resetsAt_sec === b.resetsAt_sec && (a.accountKey ?? null) === (b.accountKey ?? null);
}

const running = new Map<string, Progress & { stalled: boolean }>();

export function activeRows(now_ms = Date.now(), opts: { autoArchiveIdleMinutes?: number | null } = {}): Row[] {
  const meta = readMeta();
  const list = tmux.listSessions();
  for (const s of list) seenLive.add(s.id);
  // Sessions opened before the pane-died hook existed get it now (options only; nothing restarts).
  tmux.armSnapshots(list.filter((s) => !s.dead && meta[s.id]).map((s) => s.id));
  const screens = tmux.captureMany(list.map((s) => s.id), { ansi:true });
  for (const id of running.keys()) if (!screens.has(id)) running.delete(id);
  const pinOrder = readSessionOrder();
  const pinMap = new Map(pinOrder.map((id, idx) => [id, idx]));
  const autoMin = opts.autoArchiveIdleMinutes ? Math.max(MIN_ARCHIVE_MINUTES, opts.autoArchiveIdleMinutes) : null;
  const policy = loadPolicy();
  const nowDate = new Date(now_ms);
  const accountHints = new Map<string, AccountQuotaHint>();
  const hintFor = (agentRaw: string | null, accountId: string | null): AccountQuotaHint => {
    if (!agentRaw || !isAgent(agentRaw)) return { key: null, overThreshold: false, resetsAt_sec: null };
    const cacheKey = `${agentRaw}:${accountId ?? ""}`;
    const cached = accountHints.get(cacheKey);
    if (cached) return cached;
    const login = findLogin(policy, agentRaw, accountId);
    if (!login) {
      const empty = { key: null, overThreshold: false, resetsAt_sec: null };
      accountHints.set(cacheKey, empty);
      return empty;
    }
    const status = agentStatus(agentRaw, policy.rules, nowDate, login);
    const overThreshold = status.blockCode === "over-threshold" || status.blockCode === "over-threshold-stale";
    const resetsAt_sec =
      (!status.verdict.ok ? (status.verdict.resetsAt_sec ?? null) : null) ??
      status.fiveHourResetsAt_sec ??
      status.sevenDayResetsAt_sec ??
      null;
    const hint = { key: login.key, overThreshold, resetsAt_sec };
    accountHints.set(cacheKey, hint);
    return hint;
  };

  let metaChanged = false;
  const rows: Row[] = list.map((s) => {
    const m = meta[s.id];
    if (m?.ended) {
      // Running again (a tmux hiccup, not an exit): it is not ended.
      delete meta[s.id].ended;
      tmux.clearEndedSignal(s.id);
      metaChanged = true;
    }
    const screen = screens.get(s.id) ?? "";
    const st = classifyScreen(screen, now_ms);
    const agentName = s.agent ?? m?.agent ?? null;
    const accountId = m?.accountId ?? null;
    const q = resolveQuotaAttention(st, m?.quotaStopped, hintFor(agentName, accountId), now_ms);
    if (!sameQuotaStopped(m?.quotaStopped, q.nextStopped)) {
      if (q.nextStopped) {
        // Only when the screen turns to quota: a relative "Resets in 1h" read again later is the same notice.
        const fresh = !m?.quotaStopped || m.quotaStopped.accountKey !== q.nextStopped.accountKey;
        if (q.nextStopped.accountKey && fresh) recordQuotaHit(q.nextStopped.accountKey, q.nextStopped.resetsAt_sec, `session ${s.id}`, now_ms);
        meta[s.id] = {
          ...(m ?? { agent: agentName ?? "shell", cwd: s.cwd ?? "", prompt: "", createdAt_ms: now_ms }),
          quotaStopped: q.nextStopped,
        };
        metaChanged = true;
      } else if (meta[s.id]?.quotaStopped !== undefined) {
        delete meta[s.id].quotaStopped;
        metaChanged = true;
      }
    }
    if (q.attention === "quota" && q.nextStopped && agentName) {
      const accountKey = q.nextStopped.accountKey ?? [agentName, accountId].filter(Boolean).join(":");
      const record = meta[s.id];
      const replies=quotaReplies(screen);
      const newReply=record?.quotaWatch && replies>record.quotaWatch.replies && st.attention==="quota";
      if (record && (!record.quotaWatch || record.quotaWatch.accountKey !== accountKey || newReply)) {
        const at_ms = newReply ? now_ms : q.nextStopped.at_ms;
        const reset = st.quotaResetsAt_sec === null ? null : at_ms + (st.quotaResetsAt_sec * 1000 - now_ms);
        record.quotaWatch = { at_ms, accountKey, reset, replies };
        if (newReply) {
          record.quotaStopped={...q.nextStopped, at_ms};
          recordQuotaHit(accountKey, st.quotaResetsAt_sec, "session "+s.id, now_ms);
        }
        metaChanged = true;
      }
    } else if (m?.quotaWatch && st.busy) {
      delete m.quotaWatch;
      metaChanged = true;
    }
    const attention = q.attention;
    const state = stateOf({ ...st, attention });
    const previous = running.get(s.id);
    const last = progress(previous, state, stripAnsi(screen), now_ms);
    const status = reportedState(state, last?.at, now_ms, policy.stallMs);
    const stalled = status === "co-the-treo";
    if (Boolean(previous?.stalled) !== stalled) boardChanged("sessions");
    if (last) running.set(s.id, { ...last, stalled });
    else running.delete(s.id);
    const activity = parseActivity(screen, st);
    const idle = screens.has(s.id) && state === "idle" && attention === null && !st.interactiveMenu && activity.kind !== "background";
    const idleSince = idle ? (m?.idleSince_ms ?? now_ms) : undefined;
    if (idleSince !== m?.idleSince_ms) {
      const record = meta[s.id] ??= { agent: agentName ?? "shell", cwd: s.cwd ?? "", prompt: "", createdAt_ms: now_ms };
      if (idleSince === undefined) delete record.idleSince_ms;
      else record.idleSince_ms = idleSince;
      metaChanged = true;
    }
    const idleSeconds = idleSince === undefined ? null : Math.max(0, Math.floor((now_ms - idleSince) / 1000));
    const createdAt_ms = meta[s.id]?.createdAt_ms ?? null;
    const activityAt_ms = idleSince ?? now_ms;
    let archivedAt: number | null = isArchivedMeta(m) ? (m!.archivedAt_ms as number) : null;
    // Never leave a working or attention-needing session hidden in archive.
    if (archivedAt !== null && (state === "working" || attention !== null)) {
      if (meta[s.id]) {
        delete meta[s.id].archivedAt_ms;
        metaChanged = true;
      }
      archivedAt = null;
    } else if (
      archivedAt === null &&
      canAutoArchive(m) &&
      autoMin !== null &&
      autoMin > 0 &&
      idleSince !== undefined &&
      now_ms - Math.max(idleSince, m?.restoredAt_ms ?? 0) >= autoMin * 60_000
    ) {
      meta[s.id].archivedAt_ms = now_ms;
      metaChanged = true;
      archivedAt = now_ms;
    }
    return {
      id: s.id,
      agent: agentName,
      fallbackReason: m?.fallbackReason,
      accountId,
      openedBy: m?.openedBy ?? null,
      role: m?.role,
      handedOffTo: m?.handedOffTo,
      originalOpenedBy: m?.originalOpenedBy,
      level: m?.level ?? null,
      cwd: m?.worktree?.path ?? m?.cwd ?? s.cwd,
      title: cleanTitle(m?.title) || autoTitle(m?.worktree?.path ?? m?.cwd ?? s.cwd ?? "", m?.prompt ?? "", agentName),
      state,
      status,
      onScreen: s.attached,
      unplaced: false,
      idleSeconds,
      createdAt_ms,
      activityAt_ms,
      pinIndex: archivedAt !== null ? null : (pinMap.get(s.id) ?? null),
      live: true,
      attention,
      quotaResetsAt_sec: q.quotaResetsAt_sec,
      interactiveMenu: st.interactiveMenu,
      archived: archivedAt !== null,
      archivedAt_ms: archivedAt,
      tail: st.tail,
      prompt: attention === "approval" ? parseChoiceBox(screen) : null,
      activity,
    };
  });
  if (metaChanged) writeMeta(meta);
  // Persist the episode identity first. Replay it if core stops between the two writes.
  for (const [id,screen] of screens) {
    const m=meta[id];
    if (m?.quotaWatch) {
      const {at_ms,accountKey,reset}=m.quotaWatch;
      observeIncident(id,m.agent,accountKey,at_ms,reset,screen);
    }
  }
  rows.push(...endedRows(meta, new Set(list.map((s) => s.id)), now_ms, pinMap, autoMin));
  rows.sort((a, b) => {
    if (a.pinIndex !== null && b.pinIndex !== null) return a.pinIndex - b.pinIndex;
    if (a.pinIndex !== null) return -1;
    if (b.pinIndex !== null) return 1;
    if (b.activityAt_ms !== a.activityAt_ms) return b.activityAt_ms - a.activityAt_ms;
    return (b.createdAt_ms ?? 0) - (a.createdAt_ms ?? 0);
  });
  return rows;
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Sessions this core process has seen running in tmux (or started). One that goes missing after that
 *  ended while Baton watched; one never seen is a leftover record from before, and goes to the archive. */
const seenLive = new Set<string>();
const tailCache = new Map<string, { mtime: number; tail: string[] }>();

function endedTail(id: string, now_ms: number): string[] {
  const mtime = tmux.endedScreenMtime(id);
  if (mtime === null) return [];
  const hit = tailCache.get(id);
  if (hit && hit.mtime === mtime) return hit.tail;
  const tail = classifyScreen(tmux.endedScreen(id) ?? "", now_ms).tail;
  tailCache.set(id, { mtime, tail });
  return tail;
}

/** Sessions Baton opened whose tmux session is gone. They stay as stopped (live: false, `ended`), with
 *  the last screen the pane-died hook saved, so their link, title and output still open. Nothing is
 *  deleted: records nobody saw end (left from before) go to the archive, like any archived session;
 *  `autoArchiveIdleMinutes`, when the user set it, counts from the moment the agent stopped. */
function endedRows(meta: Record<string, Meta>, live: Set<string>, now_ms: number, pinMap: Map<string, number>, autoMin: number | null): Row[] {
  let changed = false;
  const rows: Row[] = [];
  for (const [id, m] of Object.entries(meta)) {
    if (live.has(id) || !ID_RE.test(id)) continue;
    let ended = m.ended ?? null;
    if (!ended) {
      const sig = tmux.endedSignal(id);
      ended = sig
        ? { at_ms: sig.at_ms, cause: "agent-exited", exitStatus: sig.exitStatus, detectedAt_ms: now_ms }
        : { at_ms: null, cause: "tmux-gone", detectedAt_ms: now_ms };
      const leftover = sig === null && !seenLive.has(id);
      meta[id] = { ...m, ended, ...(leftover && !isArchivedMeta(m) ? { archivedAt_ms: now_ms } : {}) };
      changed = true;
    }
    if (ended.cause === "closed") continue;
    const endedAt = ended.at_ms ?? ended.detectedAt_ms;
    if (
      !isArchivedMeta(meta[id]) &&
      canAutoArchive(m) &&
      autoMin !== null &&
      autoMin > 0 &&
      now_ms - Math.max(endedAt, m.restoredAt_ms ?? 0) >= autoMin * 60_000
    ) {
      meta[id] = { ...meta[id], archivedAt_ms: now_ms };
      changed = true;
    }
    const mm = meta[id];
    const archivedAt = isArchivedMeta(mm) ? (mm.archivedAt_ms as number) : null;
    const cwd = mm.worktree?.path ?? mm.cwd ?? null;
    rows.push({
      id,
      agent: mm.agent ?? null,
      fallbackReason: mm.fallbackReason,
      accountId: mm.accountId ?? null,
      openedBy: mm.openedBy ?? null,
      role: mm.role,
      handedOffTo: mm.handedOffTo,
      originalOpenedBy: mm.originalOpenedBy,
      level: mm.level ?? null,
      cwd,
      title: cleanTitle(mm.title) || autoTitle(cwd ?? "", mm.prompt ?? "", mm.agent ?? null),
      state: "idle",
      status: "idle",
      onScreen: false,
      unplaced: false,
      idleSeconds: Math.max(0, Math.round((now_ms - endedAt) / 1000)),
      createdAt_ms: mm.createdAt_ms ?? null,
      activityAt_ms: endedAt,
      pinIndex: archivedAt !== null ? null : (pinMap.get(id) ?? null),
      live: false,
      ended,
      attention: null,
      interactiveMenu: false,
      archived: archivedAt !== null,
      archivedAt_ms: archivedAt,
      tail: endedTail(id, now_ms),
      prompt: null,
    });
  }
  if (changed) writeMeta(meta);
  return rows;
}

/** A session this host knows: running in tmux, or ended with its record kept. */
const knownSession = (id: string): boolean => tmux.hasSession(id) || (ID_RE.test(id) && readMeta()[id] !== undefined);

export function archiveSession(id: string, now_ms = Date.now()): { ok: boolean; archivedAt_ms: number | null } {
  if (!knownSession(id)) return { ok: false, archivedAt_ms: null };
  const all = readMeta();
  const prev = all[id];
  const live = prev ? undefined : tmux.listSessions().find((s) => s.id === id);
  const at = isArchivedMeta(prev) ? (prev!.archivedAt_ms as number) : now_ms;
  all[id] = {
    ...(prev ?? { agent: live?.agent ?? "shell", cwd: live?.cwd ?? "", prompt: "", createdAt_ms: now_ms }),
    archivedAt_ms: at,
  };
  writeMeta(all);
  removeFromSessionOrder(id);
  // A head that is put away takes its plan off the board too.
  retirePlan(id);
  return { ok: true, archivedAt_ms: at };
}

export function unarchiveSession(id: string, now_ms = Date.now()): boolean {
  if (!knownSession(id)) return false;
  const all = readMeta();
  if (all[id]?.archivedAt_ms !== undefined) {
    delete all[id].archivedAt_ms;
    all[id].restoredAt_ms = now_ms;
    writeMeta(all);
  }
  restorePlan(id);
  return true;
}

export function cleanupIdleSessions(opts: { action: "archive" | "close"; minIdleSeconds?: number; now_ms?: number }): {
  action: "archive" | "close";
  count: number;
  ids: string[];
} {
  const now = opts.now_ms ?? Date.now();
  const minIdle = Math.max(0, Math.floor(opts.minIdleSeconds ?? 0));
  const targets = activeRows(now).filter(
    (r) => r.live && !r.archived && r.state === "idle" && r.activity?.kind !== "background" && r.attention === null && !r.interactiveMenu && r.idleSeconds !== null && r.idleSeconds >= minIdle,
  );
  const ids = targets.map((r) => r.id);
  if (ids.length === 0) return { action: opts.action, count: 0, ids };
  if (opts.action === "archive") {
    const all = readMeta();
    for (const r of targets) {
      all[r.id] = {
        ...(all[r.id] ?? { agent: r.agent ?? "shell", cwd: r.cwd ?? "", prompt: "", createdAt_ms: now }),
        archivedAt_ms: now,
      };
    }
    writeMeta(all);
    for (const id of ids) retirePlan(id);
  } else {
    for (const id of ids) closeSession(id, "auto-cleanup");
  }
  return { action: opts.action, count: ids.length, ids };
}

/** Archived only hides a session; its agent keeps its memory. Close the ones idle past `hours`. */
export function closeStaleArchived(hours: number | null, now_ms = Date.now()): string[] {
  if (hours === null) return [];
  const ids = activeRows(now_ms)
    .filter((r) => (r.live || hours === 0) && r.archived && r.state === "idle" && r.activity?.kind !== "background" && r.attention === null && !r.interactiveMenu && r.idleSeconds !== null && r.idleSeconds >= hours * 3600)
    .map((r) => r.id);
  for (const id of ids) closeSession(id, "auto-close-archived");
  return ids;
}

/** `realpath` of an existing directory, or null. */
export function existingDir(raw: string): string | null {
  try {
    return statSync(raw).isDirectory() ? realpathSync(raw) : null;
  } catch {
    return null;
  }
}

const slug = (task: string): string =>
  task
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "worker";

/** git's output untouched (porcelain formats start lines with meaningful spaces). */
export const gitRaw = (cwd: string, args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 15000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: agentPath() } });
const git = (cwd: string, args: string[]): string => gitRaw(cwd, args).trim();

/** A fresh worktree beside the repo (`<repo>.worktrees/<slug>`) on `agent/<slug>`, forked from `base`. */
/** The worktree's copy of the folder asked for (a package inside the repo); its top when the base has none. */
function sameFolderIn(worktreeTop: string, cwd: string): string {
  const rel = git(cwd, ["rev-parse", "--show-prefix"]);
  const dir = path.resolve(worktreeTop, rel);
  return rel && existsSync(dir) ? dir : worktreeTop;
}

/** The first free `<repo>.worktrees/<slug>[-n]` folder and its branch. */
function freeWorktree(top: string, task: string): { dir: string; branch: string } | null {
  const root = `${top}.worktrees`;
  const stem = slug(task);
  for (let n = 1; n < 50; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`;
    const branch = `agent/${name}`;
    const dir = path.join(root, name);
    if (existsSync(dir) || git(top, ["branch", "--list", branch]) !== "") continue;
    return { dir, branch };
  }
  return null;
}

/** The folder a session opened with `worktree: task` will work in, before it is made (for checks at open). */
export function plannedWorktreeCwd(cwd: string, task: string, base: string): string | null {
  if (!/^[A-Za-z0-9._/-]+$/.test(base) || base.startsWith("-")) return null;
  try {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]);
    const free = freeWorktree(top, task);
    if (!free) return null;
    // as sameFolderIn: the same subfolder when the base has it, else the worktree's top
    const rel = git(cwd, ["rev-parse", "--show-prefix"]).replace(/\/+$/, "");
    if (!rel) return free.dir;
    let inBase = false;
    try {
      inBase = git(top, ["cat-file", "-t", `${base}:${rel}`]) === "tree";
    } catch {
      // not in the base
    }
    return inBase ? path.resolve(free.dir, rel) : free.dir;
  } catch {
    return null;
  }
}

export function createWorktree(cwd: string, task: string, base: string): Required<Worktree> | null {
  if (!/^[A-Za-z0-9._/-]+$/.test(base) || base.startsWith("-")) return null;
  try {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]);
    const free = freeWorktree(top, task);
    if (!free) return null;
    mkdirSync(`${top}.worktrees`, { recursive: true });
    git(top, ["worktree", "add", "-b", free.branch, free.dir, base]);
    return { path: free.dir, branch: free.branch, base: git(free.dir, ["rev-parse", "HEAD"]) };
  } catch {
    return null;
  }
}

export interface StartInput {
  dialogMode?: string;
  handoffIncidentId?: string;
  dialog?: { id?: string; nativeId: string; offset?: number; mode: string; home: string | null };
  agent: Agent;
  cwd: string;
  prompt: string;
  run: boolean;
  worktree: { task: string; base: string } | null;
  /** MCP servers the session may load (Claude); null keeps the CLI's own setup. */
  mcp?: string[] | null;
  /** Model id passed to the CLI; null keeps the CLI default. */
  model?: string | null;
  /** Effort level passed to the CLI (Claude, Codex, Copilot); null keeps the CLI default. */
  effort?: Effort | null;
  /** readable name shown on the board */
  title?: string | null;
  openedBy?: OpenedBy | null;
  role?: "head" | "review";
  /** The caller vouches for this folder: Antigravity gets the repo and the worktree as trusted. */
  trust?: boolean;
  /** An account id or `default`; null: the first of the agent's logins that may take work. */
  account?: string | null;
  /** kept on the session when Baton chose the agent */
  autoPick?: AutoPickRecord | null;
}

export type StartResult =
  | { ok: true; kind: "dialog" | "terminal"; fallbackReason?: string; sessionId: string; level: number; agent: Agent; accountId: string | null; cwd: string; worktree: Worktree | null; trusted?: boolean; skipped: string[]; skips: Skip[] }
  | { ok: false; status: number; error: string; skips?: Skip[] };

/** Antigravity asks about every new folder. Returns whether the session's folder is trusted now. */
function trustFolders(sourceCwd: string, sessionCwd: string, isWorktree: boolean, explicit: boolean, settings: string): boolean {
  try {
    let top: string | null = null;
    try {
      top = git(sourceCwd, ["rev-parse", "--show-toplevel"]);
    } catch {
      // not a git repo: only the folder itself
    }
    if (explicit) return trustAgyFolders(top ? [top, sessionCwd] : [sessionCwd], settings);
    return isWorktree && top !== null && trustAgyWorktree(top, sessionCwd, settings);
  } catch {
    return false; // trust is a convenience; the dialog still works by hand
  }
}

/** Shared hierarchy includes dialogs as well as terminals; ids in API signatures are raw UUIDs. */
export type HierarchyMeta = Pick<Meta, "openedBy" | "originalOpenedBy" | "level" | "role"> & { agent?: string };
export function readHierarchy(): Record<string, HierarchyMeta> {
  const all: Record<string, HierarchyMeta> = { ...readMeta() };
  const dir = path.join(batonHome(), "chat");
  if (existsSync(dir)) for (const file of readdirSync(dir).filter(f => f.endsWith(".meta.json"))) {
    try { all[file.slice(0, -10)] = JSON.parse(readFileSync(path.join(dir, file), "utf8")); } catch { /* damaged record */ }
  }
  return all;
}

/** Đầu não, trưởng việc, worker: no session may sit below level 3 (Huy, 2026-12-04). */
export const MAX_LEVEL = 3;

/** The level a new session gets from its signature. No parent session: 1. A parent Baton does
 *  not know (a head running outside Baton): that parent is 1, so 2. Otherwise one below it. */
export function levelOf(openedBy: OpenedBy | null | undefined, all: Record<string, HierarchyMeta>, seen = new Set<string>()): number {
  const parent = openedBy?.sessionId;
  if (!parent) return 1;
  const p = all[parent];
  if (!p) return 2;
  if (p.role === "head") return 2;
  if (typeof p.level === "number") return p.level + 1;
  if (seen.has(parent)) return 2;
  seen.add(parent);
  return levelOf(p.openedBy, all, seen) + 1;
}

/** Both transports share admission, model selection, login, trust and worktree allocation. */
export function startSession(input: StartInput, launchDialog?: (id: string, record: Meta, settings: ReturnType<typeof resolveSessionModelEffort>, login: Login) => void): StartResult {
  const level = input.role === "head" ? 1 : levelOf(input.openedBy, readHierarchy());
  if (level > MAX_LEVEL) return { ok: false, status: 409, error: `tối đa ${MAX_LEVEL} cấp: phiên cha đã ở cấp ${MAX_LEVEL}, hãy tự làm hoặc báo lên cấp trên` };
  const id = input.handoffIncidentId ?? randomUUID();
  const PATH = agentPath();
  const command = input.agent === "antigravity" ? "agy" : input.agent;
  const bin = resolveBin(command, PATH);
  if (!bin) return { ok: false, status: 400, error: `${command} is not installed (not found on PATH)` };
  const fallbackReason = launchDialog ? dialogFallbackReason(input.agent, bin) : undefined;
  // The old terminal launcher runs in auto mode. Never widen a requested restriction.
  if (fallbackReason && input.dialogMode && input.dialogMode !== "auto") {
    return { ok: false, status: 409, error: fallbackReason + " - Terminal không giữ được chế độ " + input.dialogMode };
  }
  if (fallbackReason) launchDialog = undefined;
  const onPurpose = input.account == null || input.dialog ? false : input.autoPick ? "filter" : true;
  const picked = pickLogin(input.agent, input.account ?? null, loadPolicy(), new Date(), onPurpose, !!launchDialog || !!input.dialog);
  if (!picked.ok) return picked;
  const { login } = picked;
  const resolved = resolveSessionModelEffort(input.agent, {
    cwd: input.cwd,
    title: input.title,
    prompt: input.prompt,
    model: input.model,
    effort: input.effort,
    review: input.role === "review",
  });
  if (input.dialog && login.home !== input.dialog.home) return { ok: false, status: 409, error: "Thư mục tài khoản đã đổi. Hãy mở lại bằng tài khoản của hộp thoại." };
  if (input.dialog) {
    const native = input.dialog.nativeId;
    for (const [other, record] of Object.entries(readMeta())) {
      if (record.agent === input.agent && (record.dialog?.nativeId ?? other) === native && tmux.runningPane(other))
        return {ok:false, status:409, error:"Hội thoại đã mở trong Terminal."};
    }
  }
  const argv = input.dialog
    ? dialogResumeArgv(login, input.dialog.nativeId, input.dialog.mode, input.model, input.effort ?? undefined, input.mcp)
    : agentArgv(input.agent, id, input.run ? input.prompt : "", input.mcp ?? null, login, resolved.model, resolved.effort);
  argv[0] = bin;
  let cwd = input.cwd;
  let worktree: Worktree | null = null;
  if (input.worktree) {
    worktree = createWorktree(input.cwd, input.worktree.task, input.worktree.base);
    if (!worktree) return { ok: false, status: 400, error: "could not create a worktree here (not a git repo, or bad base)" };
    cwd = sameFolderIn(worktree.path, input.cwd);
  }
  const trusted =
    input.agent === "antigravity" && (worktree !== null || input.trust === true) && trustFolders(input.cwd, cwd, worktree !== null, input.trust === true, agySettingsFile(login.home));
  const env: Record<string, string> = { MULMOTERMINAL_SESSION_ID: id, MULMOTERMINAL_SESSION_AGENT: input.agent, BATON_SESSION_ID: id, PATH };
  if (process.env.BATON_HOME) env.BATON_HOME = process.env.BATON_HOME;
  Object.assign(env, loginEnv(login));
  const record:Meta = { fallbackReason, launch: { ...resolved, mcp: input.mcp ?? null }, ...(input.dialog ? { dialog: { id: input.dialog.id, nativeId: input.dialog.nativeId, offset: input.dialog.offset } } : {}), agent: input.agent, cwd, prompt: input.prompt, title: cleanTitle(input.title), createdAt_ms: Date.now(), worktree, accountId: login.accountId, home: login.home, openedBy: input.openedBy ?? null, role: input.role, level, ...(input.autoPick ? { autoPick: input.autoPick } : {}) };

  // A recovering handoff can adopt a live target even if the core died in spawnSession.
  const reserveTerminal = !launchDialog && (input.handoffIncidentId || input.dialog);
  if (reserveTerminal) writeMeta({...readMeta(), [id]:record});
  let ok = false;
  let failure = "tmux could not start the session";
  if (launchDialog) {
    try {
      launchDialog(id, { ...record, namedAccount: onPurpose === true }, resolved, login);
      ok = true;
    } catch (error) {
      failure = error instanceof Error ? error.message : "dialog could not start";
    }
  } else {
    if (input.run && input.prompt.trim()) captureTurn(cwd, id);
    ok = tmux.spawnSession({ id, cwd, argv, env });
    if (ok) seenLive.add(id);
    else dropCheckpoints(cwd, id);
  }
  if (!ok) {
    if (reserveTerminal) {
      const all=readMeta(); delete all[id]; writeMeta(all);
    }
    if (worktree) {
      try {
        git(input.cwd, ["worktree", "remove", "--force", worktree.path]);
        git(input.cwd, ["branch", "-D", worktree.branch]);
      } catch {
        // best-effort cleanup
      }
    }
    return { ok: false, status: 500, error: failure };
  }
  if (!launchDialog && !reserveTerminal) writeMeta({...readMeta(), [id]:record});
  return { ok: true, kind: launchDialog ? "dialog" : "terminal", fallbackReason, sessionId: id, level, agent: input.agent, accountId: login.accountId, cwd, worktree, skipped: picked.skipped, skips: picked.skips, ...(input.trust ? { trusted } : {}) };
}

/** Stop a session. Its record is kept, marked closed (and by whom), so its link and transcript
 *  still say what happened instead of "no such session"; it no longer shows on the board. */
export function closeSession(id: string, by: string | null = null, now_ms = Date.now()): boolean {
  // Its last screen is saved first, like an exit. A session whose agent already exited is gone too:
  // closed means "not running any more".
  const wasLive = tmux.hasSession(id);
  const closed = tmux.snapshotAndKill(id) || tmux.killSession(id) || !tmux.hasSession(id);
  const all = readMeta();
  if (all[id]) {
    if (closed) {
      dropCheckpoints(all[id].cwd, id);
      tmux.setTerminalNotice(id);
    }
    const prev = all[id].ended;
    // Closing one that already exited keeps when and how it stopped (exit status), and adds who closed it.
    const ended: Ended = wasLive || !prev ? { at_ms: now_ms, cause: "closed", by, detectedAt_ms: now_ms } : { ...prev, cause: "closed", by };
    all[id] = { ...all[id], ended, archivedAt_ms: isArchivedMeta(all[id]) ? all[id].archivedAt_ms : now_ms };
    writeMeta(all);
  }
  removeFromSessionOrder(id);
  retirePlan(id);
  return closed;
}


// Folder → the name Huy uses for the project.
const PROJECT_NAMES: Record<string, string> = { baton_old: "Baton", Baton: "Baton", alpha_app: "Alpha", beta_old: "Beta", Beta: "Beta", Prompting: "Prompting", gamma_old: "Gamma", Gamma: "Gamma", "mini-projects": "Mini projects" };

/** "Baton web - chat slash" from …/baton_old/web.worktrees/chat-slash; "Beta" from …/beta_old. */
export function projectLabel(dir: string): string {
  const parts = dir.split("/").filter(Boolean);
  const i = parts.findIndex((x) => x in PROJECT_NAMES || x.replace(/\.worktrees$/, "") in PROJECT_NAMES);
  if (i < 0) return parts.at(-1) ?? "";
  const name = PROJECT_NAMES[parts[i].replace(/\.worktrees$/, "")];
  const rest = parts.slice(i + 1).map((x) => x.replace(/\.worktrees$/, "")).filter((x) => x !== "app" || parts.length === i + 2);
  const words = [name, ...rest].map((x) => x.replace(/[-_]+/g, " "));
  return [...new Set(words)].join(" ");
}

/** "agent - project - task" (agent omitted when unknown): "claude - Beta - Đổi model ở localhost không đồng bộ". */
export function autoTitle(dir: string, prompt: string, agent?: string | null): string {
  const project = projectLabel(dir);
  const text = prompt.replace(/\s+/g, " ").trim().replace(/^(Việc mới[^:]*:|Huy (đã )?(duyệt|báo)[^:]*:)\s*/i, "");
  let task = text.split(/(?<=[.!?])\s|\s\(|\s—\s/)[0] ?? "";
  if (task.length > 60) task = task.slice(0, 60).replace(/\s+\S*$/, "") + "…";
  return [agent, project, task].filter(Boolean).join(" - ");
}

export function cleanTitle(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const v = t.replace(/\s+/g, " ").trim().replace(/\s+\u00b7\s+/g, " - ").slice(0, 80);
  return v || null;
}

const oneLine = (v: string, max: number): string => v.replace(/\s+/g, " ").trim().slice(0, max);

/** A signature as sent by a caller; undefined when it is not usable. */
export function cleanOpenedBy(raw: unknown): OpenedBy | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { agent, sessionId, note, name } = raw as Record<string, unknown>;
  if (typeof agent !== "string" || !oneLine(agent, 40)) return undefined;
  const out: OpenedBy = { agent: oneLine(agent, 40) };
  for (const [key, value, max] of [["sessionId", sessionId, 80], ["note", note, 120], ["name", name, 60]] as const) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return undefined;
    if (oneLine(value, max)) out[key] = oneLine(value, max);
  }
  return out;
}

/** Sessions kept outside the terminal store (chats), so they can be signed too. */
export interface OtherSessions {
  read(id: string): HierarchyMeta | null;
  sign(id: string, openedBy: OpenedBy, level?: number): void;
}

export type SignResult = { ok: true } | { ok: false; status: number; error: string };

/** Sign sessions after they were opened. An agent may only claim unsigned ones; Huy, on the board,
 *  may also rename a signature. All of `ids` change, or none. */
export function signSessions(ids: string[], openedBy: OpenedBy, byBoard: boolean, others: OtherSessions): SignResult {
  const all = readMeta();
  const live = tmux.listSessions();

  for (const id of ids) {
    const l = live.find((s) => s.id === id);
    if (!all[id] && l) all[id] = { agent: l.agent ?? "shell", cwd: l.cwd ?? "", prompt: "", createdAt_ms: Date.now() };
    const found = all[id] ?? others.read(id);
    if (!found) return { ok: false, status: 404, error: `no such session: ${id}` };
    if (found.openedBy && !byBoard) return { ok: false, status: 409, error: `phiên ${id} đã có chữ ký; chỉ Huy đổi được, trên bảng Baton` };
  }
  const graph = { ...readHierarchy(), ...all };
  for (const id of ids) graph[id] = { ...graph[id], openedBy };
  const walked = new Set<string>();
  for (let p = openedBy.sessionId; p && !walked.has(p); p = graph[p]?.openedBy?.sessionId) {
    if (ids.includes(p)) return { ok: false, status: 409, error: "chữ ký tạo vòng: một phiên không thể nằm dưới chính nó" };
    walked.add(p);
  }
  // the signed sessions and everything under them move to a new level
  const moved = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, m] of Object.entries(graph)) {
      if (!moved.has(id) && m.openedBy?.sessionId && moved.has(m.openedBy.sessionId)) {
        moved.add(id);
        grew = true;
      }
    }
  }
  for (const id of moved) graph[id] = { ...graph[id], level: undefined };
  const levels = [...moved].map((id) => [id, graph[id].role === "head" ? 1 : levelOf(graph[id].openedBy, graph)] as const);
  if (levels.some(([, level]) => level > MAX_LEVEL)) return { ok: false, status: 409, error: `tối đa ${MAX_LEVEL} cấp: ký như vậy sẽ có phiên ở cấp ${MAX_LEVEL + 1}` };
  for (const [id, level] of levels) {
    if (all[id]) all[id] = { ...all[id], openedBy: graph[id].openedBy, level };
    else others.sign(id, graph[id].openedBy!, level);
  }
  if (levels.some(([id]) => all[id])) writeMeta(all);
  return { ok: true };
}

/** Rename a session on the board (empty title: back to the automatic one). */
export function renameSession(id: string, title: unknown): boolean {
  if (!knownSession(id)) return false;
  const all = readMeta();
  const live = all[id] ? undefined : tmux.listSessions().find((s) => s.id === id);
  all[id] = { ...(all[id] ?? { agent: live?.agent ?? "shell", cwd: live?.cwd ?? "", prompt: "", createdAt_ms: Date.now() }), title: cleanTitle(title) };
  writeMeta(all);
  return true;
}

export interface SessionHandoff {
  sessionId: string;
  agent: string | null;
  accountId: string | null;
  cwd: string;
  branch: string | null;
  worktree: Worktree | null;
  title: string;
  prompt: string;
  lastUser: string;
  lastAssistant: string;
  gitStatus: string;
  diffStat: string;
  recentCommits: string[];
}

export interface HandoffChatFallback {
  cwd: string;
  agent?: string | null;
  account?: string | null;
  title?: string | null;
}

const STATUS_LETTER: Record<string, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "?",
  conflicted: "U",
};

function chatLastTurn(id: string): { lastUser: string; lastAssistant: string } {
  const events = readChatLog(id);
  let lastUser = "";
  let lastAssistant = "";
  for (const e of events) {
    if (e.t === "user" && e.text.trim()) lastUser = e.text.trim();
    else if (e.t === "text" && e.text.trim()) lastAssistant = e.text.trim();
    else if (e.t === "turn_end" && e.result.trim()) lastAssistant = e.result.trim();
  }
  return { lastUser, lastAssistant };
}

function recentBranchCommits(cwd: string, branch: string | null, base?: string): string[] {
  try {
    const args = base
      ? ["log", "--oneline", "-n", "5", `${base}..HEAD`]
      : branch && branch !== "main" && branch !== "master"
        ? ["log", "--oneline", "-n", "5", "HEAD"]
        : null;
    if (!args) return [];
    return git(cwd, args).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 5);
  } catch {
    return [];
  }
}

/** 0-token handoff draft from the session's transcript (or chat log / screen tail) and git changes. */
export function buildSessionHandoff(id: string, chatFallback?: HandoffChatFallback | null): SessionHandoff | null {
  const m = readMeta()[id];
  const live = m || chatFallback ? undefined : tmux.listSessions().find((s) => s.id === id);
  const cwd = m?.worktree?.path ?? m?.cwd ?? chatFallback?.cwd ?? live?.cwd ?? null;
  if (!cwd) return null;
  const isChatOnly = !m && !live && Boolean(chatFallback);
  const agent = m?.agent ?? chatFallback?.agent ?? live?.agent ?? tmux.sessionAgent(id);
  const title = cleanTitle(m?.title ?? chatFallback?.title ?? undefined) || autoTitle(cwd, m?.prompt ?? "", agent);
  let lastUser = m?.prompt?.trim() ?? "";
  let lastAssistant = "";
  if (isChatOnly) {
    const turn = chatLastTurn(id);
    if (turn.lastUser) lastUser = turn.lastUser;
    if (turn.lastAssistant) lastAssistant = turn.lastAssistant;
  } else {
    if (agent === "claude") {
      const turn = claudeLastTurn(m?.dialog?.nativeId ?? id, cwd, m?.home ?? null);
      if (turn.lastUser) lastUser = turn.lastUser;
      if (turn.lastAssistant) lastAssistant = turn.lastAssistant;
    }
    if (!lastAssistant) {
      const rawScreen = tmux.capture(id) ?? "";
      const lines = cleanLines(rawScreen).slice(-12);
      if (lines.length > 0) lastAssistant = lines.join("\n");
    }
  }
  const ch = sessionChanges(cwd, id);
  const branch = ch.isRepo ? ch.branch : null;
  const gitStatus = ch.isRepo
    ? ch.files
        .slice(0, 20)
        .map((f) => `${STATUS_LETTER[f.status] ?? "M"} ${f.oldPath ? `${f.oldPath} -> ${f.path}` : f.path}`)
        .join("\n")
    : "";
  const diffStat = ch.isRepo
    ? ch.files
        .slice(0, 20)
        .map((f) => {
          const tag = STATUS_LETTER[f.status] ?? "M";
          const name = f.oldPath ? `${f.oldPath} -> ${f.path}` : f.path;
          const delta = f.binary ? " (binary)" : ` (+${f.additions} -${f.deletions})`;
          return `${tag} ${name}${delta}`;
        })
        .join("\n")
    : "";
  const recentCommits = ch.isRepo ? recentBranchCommits(cwd, branch, m?.worktree?.base) : [];
  const clipText = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  const changeHeader = ch.isRepo
    ? diffStat
      ? `- Thay đổi chưa commit (${ch.summary.files} file, +${ch.summary.additions} -${ch.summary.deletions}${ch.summary.files > 20 ? ", hiện 20 đầu" : ""}):\n${diffStat}`
      : "- Thay đổi chưa commit: sạch"
    : "- Thay đổi chưa commit: không phải kho git";
  const parts = [
    `Tiếp tục việc đang dở từ phiên ${agent ?? "agent"} (chuyển phiên / hết quota):`,
    `- Thư mục: ${cwd}`,
    branch ? `- Nhánh git: ${branch}${m?.worktree?.base ? ` (tách từ ${m.worktree.base.slice(0, 8)})` : ""}` : null,
    lastUser ? `- Yêu cầu cuối: ${clipText(lastUser.replace(/\s+/g, " "), 500)}` : null,
    lastAssistant ? `- Phản hồi cuối của phiên trước:\n${clipText(lastAssistant, 1200)}` : null,
    changeHeader,
    recentCommits.length > 0 ? `- Commit gần nhất trên nhánh:\n${recentCommits.join("\n")}` : null,
    "Kiểm tra lại trạng thái hiện tại rồi làm tiếp phần còn dở.",
  ].filter(Boolean);
  return {
    sessionId: id,
    agent,
    accountId: m?.accountId ?? chatFallback?.account ?? null,
    cwd,
    branch,
    worktree: m?.worktree ?? null,
    title: title ? `Tiếp: ${title}` : "",
    prompt: parts.join("\n"),
    lastUser,
    lastAssistant,
    gitStatus,
    diffStat,
    recentCommits,
  };
}
