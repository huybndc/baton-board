import { captureTurn, dropCheckpoints } from "./checkpoints.ts";
import { boardChanged } from "./events.ts";
import { randomUUID } from "node:crypto";
import { cleanOpenedBy, levelOf, MAX_LEVEL, readHierarchy, readMeta, writeMeta, closeSession, startSession, unarchiveSession, readSessionOrder, writeSessionOrder, type OpenedBy, type StartInput, type Meta, type OtherSessions } from "./sessions.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { chatDir, readChatLog, type ChatState, type Stamped } from "./chat.ts";
import { supportedTurn, type TurnSettings } from "./dialogModels.ts";
import { DRIVERS, type Driver } from "./drivers.ts";
import { acpDriverFor, findAcpAgent } from "./acpAgents.ts";
import { AGY_DEFAULT_MODEL, CLAUDE_DEFAULT_EFFORT, CLAUDE_DEFAULT_MODEL, CLAUDE_REVIEW_MODEL, CODEX_DEFAULT_EFFORT, CODEX_DEFAULT_MODEL, COPILOT_DIALOG_DEFAULT_MODEL, isAgent, isCopilotFusionModel, isEffort, type Effort } from "./agents.ts";
import { importTerminal, transcriptOffset } from "./terminalTurns.ts";
import { runningPane } from "./tmux.ts";
import { DEFAULT_ACCOUNT, loginArgs, loginEnv, ownClaudeLoginDropped, type Login } from "./accounts.ts";
import { activeQuotaHit } from "./quotaHits.ts";
import { recordChatLimit, recoveryAllowed, replacement } from "./recovery.ts";
import { reportedState } from "./stall.ts";
import { guardedClaude, pickLogin, findLogin, loadPolicy } from "./policy.ts";
import { uploadPath } from "./uploads.ts";

export type ChatMeta = {
  nativeAfter?: number; nativeId?: string; quotaAt?: number;
  prompt?: string;
  worktree?: Meta["worktree"];
  autoPick?: Meta["autoPick"];
  mcp?: string[] | null;
  guarded?: boolean;
  namedAccount?: boolean;
  id: string; agent?: string; cwd: string; model: string | null; effort?: Effort; turnSettings?: TurnSettings; mode: string; modeV?: number; title: string | null; account: string | null; home: string | null; createdAt: number; closed?: boolean; openedBy?: OpenedBy | null; originalOpenedBy?: OpenedBy | null; handedOffTo?: string; role?: "head" | "review"; level?: number };

/** Chats saved before 4/12 (no `modeV`) say "default" only because nothing else could be picked: they run in auto. */
const runMode = (m: ChatMeta): string => (!m.modeV && (m.mode === "default" || !m.mode) ? "auto" : m.mode);

const heartbeat = new WeakMap<Driver, number>();
function chatStatus(driver: Driver | undefined, state: ChatState, timeout: number) {
  return reportedState(state, driver && heartbeat.get(driver), Date.now(), timeout);
}

const live = new Map<string, Driver>();
const stalled = new WeakSet<Driver>();

// Clock-only transitions also invalidate the board. A delta only needs to
// notify the board when it clears a warning, not for every token.
export function checkChatStalls(timeout: number) {
  for (const driver of live.values()) {
    const silent = chatStatus(driver, driver.state, timeout) === "co-the-treo";
    if (silent === stalled.has(driver)) continue;
    if (silent) stalled.add(driver);
    else stalled.delete(driver);
    boardChanged("chats");
  }
}

type ChatMessage = ReturnType<typeof withImages> & { settings?: TurnSettings };
const pending = new WeakMap<Driver, ChatMessage[]>();
const isBusy = (s: Driver): boolean => s.state === "working" || s.state === "waiting";

// Queue changes can happen without a state event. Notify open streams only,
// never persist unsent drafts in the transcript.
const queueListeners = new WeakMap<Driver, Set<() => void>>();
function queueChanged(s: Driver) {
  queueListeners.get(s)?.forEach(notify => notify());
}

function queueSnapshot(s: Driver) {
  // Match the session title preview length and omit generated upload paths.
  const queued = (pending.get(s) ?? []).map(({ text, paths }) => {
    const body = paths.length ? text.slice(0, text.lastIndexOf(IMAGE_NOTE)).trimEnd() : text;
    return body.slice(0, 80).replace(/[\uD800-\uDBFF]$/, "");
  });
  return { queuedCount: queued.length, queued };
}

function sendNext(s: Driver): void {
  const queue = pending.get(s);
  const next = queue?.[0];
  if (!next || isBusy(s)) return;
  try { ensureDialogCanSend(s.id, true); }
  catch { pending.delete(s); queueChanged(s); return; }
  // send() emits working synchronously. Its status must exclude this message.
  queue.shift();
  try { sendMessage(s, next); }
  catch (error) {
    queue.unshift(next);
    throw error;
  }
}
function sendMessage(s: Driver, message: ChatMessage): void {
  const meta = readChatMeta(s.id);
  if (meta?.handedOffTo && meta.quotaAt) throw new ChatHttpError(409, "Session handed off");
  if (meta?.quotaAt) {
    const agent = meta.agent ?? "claude";
    const policy = loadPolicy();
    const current = isAgent(agent) && findLogin(policy, agent, meta.account);
    const now = new Date();
    if (!current || current.home !== meta.home || !recoveryAllowed(current, policy, now) ||
        !pickLogin(current.agent, meta.account ?? DEFAULT_ACCOUNT, policy, now, false, true).ok) {
      if (s.background) throw new ChatHttpError(409, "Background work is still running");
      const target = replacement(agent, meta.account, meta.role === "review" || meta.mcp != null || runMode(meta) !== "auto");
      if (!target) throw new ChatHttpError(409, "No login available after quota limit");
      // A native thread belongs to one login. Retain the Baton log and queue,
      // but start a new native thread and never replay a partially executed command.
      const queue = pending.get(s);
      const previous = s.backlog(0).findLast(e => e.t === "user");
      live.delete(s.id);
      s.close();
      const changed = agent !== target.agent;
      const next: ChatMeta = { ...meta, agent:target.agent, account:target.accountId, home:target.home,
        guarded:guardedClaude(target), namedAccount:false, quotaAt:undefined, nativeId:randomUUID(), nativeAfter:readChatLog(s.id).at(-1)?.seq ?? 0,
        ...(changed ? {effort:undefined, turnSettings:undefined, ...dialogDefaults(target.agent, null, undefined, meta.role)} : {}) };
      writeFileSync(metaFile(s.id), JSON.stringify(next));
      const driver = session(s.id);
      if (queue) pending.set(driver, queue);
      const context = previous?.t === "user" ? "Previous request (context only): " + previous.text + "\nNew request: " : "";
      driver.send(context + message.text, message.paths, changed ? undefined : message.settings ?? next.turnSettings);
      return;
    }
    delete meta.quotaAt;
    writeFileSync(metaFile(s.id), JSON.stringify(meta));
  }
  s.send(message.text, message.paths, message.settings ?? meta?.turnSettings);
}
const metaFile = (id: string): string => path.join(chatDir(), `${id}.meta.json`);
const ID = /^[0-9a-f-]{36}$/;

export class ChatHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function readChatMeta(id: string): ChatMeta | null {
  try {
    return JSON.parse(readFileSync(metaFile(id), "utf8")) as ChatMeta;
  } catch {
    return null;
  }
}

function session(id: string): Driver {
  if (!ID.test(id)) throw new ChatHttpError(404, "no such chat");
  let s = live.get(id);
  if (s) return s;
  const meta = readChatMeta(id);
  if (!meta) throw new ChatHttpError(404, "no such chat");
  const agent = meta.agent ?? "claude";
  const make = DRIVERS[agent] ?? acpDriverFor(agent);
  if (!make) throw new ChatHttpError(400, `no chat driver for ${agent}`);
  const quotaKey = isAgent(agent) ? (meta.account ? agent + ":" + meta.account : agent) : null;
  if (isAgent(agent)) {
    const login: Login = { agent, home: meta.home ?? null, accountId: meta.account ?? null, label: agent,
      key: quotaKey!, quotaLimited: meta.guarded ?? false };
    const requireResume = agent === "copilot" && Object.values(readMeta()).some(r => r.dialog?.id === id && r.agent === agent);
    s = make({ id, requireResume, nativeAfter: meta.nativeAfter, nativeId: meta.nativeId, cwd: meta.cwd, model: meta.model, effort: meta.effort, mode: runMode(meta), env: { ...loginEnv(login), BATON_SESSION_ID: id }, args: loginArgs(login), mcp: meta.mcp, login });
  } else {
    s = make({ id, cwd: meta.cwd, model: meta.model, effort: meta.effort, mode: runMode(meta), env: { BATON_SESSION_ID: id } });
  }
  live.set(id, s);
  const driver = s;
  s.subscribe(e => {
    if (live.get(id) !== driver) return;
    // All drivers emit user synchronously before writing to the CLI.
    // Queued messages only reach this point when their turn starts.
    if (e.t === "user" || (e.t === "init" && driver.state === "idle" && agent === "claude")) captureTurn(driver.cwd, id);
    heartbeat.set(driver, e.at);
    if (stalled.delete(driver)) boardChanged("chats");
    if (quotaKey && recordChatLimit(quotaKey, id, e)) {
      boardChanged("chats", "quota");
      const current = readChatMeta(id);
      if (current && !current.quotaAt) writeFileSync(metaFile(id), JSON.stringify({...current, quotaAt:e.at}));
    }
    if (e.t === "state" && e.state === "closed" && !readChatMeta(id)?.quotaAt) pending.delete(driver);
    // Token deltas belong only on the open conversation's stream.
    if (e.t === "permission" || e.t === "permission_done") boardChanged("chats", "approvals");
    else if (e.t === "state" || e.t === "background") boardChanged("chats", "quota");
    else if (e.t === "text" || e.t === "user" || e.t === "turn_end") boardChanged("chats");
    if (e.t === "turn_settings") {
      const current = readChatMeta(id);
      if (current) writeFileSync(metaFile(id), JSON.stringify({ ...current, model: e.settings.model,
        effort: isEffort(e.settings.effort) ? e.settings.effort : undefined, turnSettings: e.settings }));
    }
    if (e.t !== "state" || !pending.get(driver)?.length) return;
    if (e.state !== "idle" && !(e.state === "closed" && readChatMeta(id)?.quotaAt)) return;
    // Send after all listeners have received the idle event for the completed turn.
    queueMicrotask(() => {
      if (live.get(id) !== driver || isBusy(driver)) return;
      // A blocked switch leaves the queue intact. The next submission rechecks policy.
      try { sendNext(driver); }
      catch (error) { if (!(error instanceof ChatHttpError)) console.error("chat dispatch", error); }
    });
  });
  return s;
}

/** How the turn after the last user message ended: none sent yet, still open, or closed by a turn_end. */
export function lastTurn(log: readonly Stamped[]): "none" | "open" | "ok" | "failed" {
  let r: "none" | "open" | "ok" | "failed" = "none";
  for (const e of log) {
    if (e.t === "user") r = "open";
    else if (e.t === "turn_end" && r === "open") r = e.ok ? "ok" : "failed";
  }
  return r;
}

/** The one state Baton reports for a chat. working/waiting come only from a driver that runs now (a `state`
 *  line in the log is history, not liveness); a turn with no confirmed success and nothing running is interrupted. */
export function chatState(driver: ChatState | undefined, log: readonly Stamped[]): ChatState {
  if (driver === "working" || driver === "waiting") return driver;
  const t = lastTurn(log);
  if (t === "open" || t === "failed") return "interrupted";
  return driver ?? "idle";
}

const chatQuota = (m: ChatMeta) => m.quotaAt && activeQuotaHit([m.agent ?? "claude", m.account].filter(Boolean).join(":"));

const summary = (m: ChatMeta, timeout = loadPolicy().stallMs, records = readMeta()) => {
  const terminalId = linkedTerminal(m.id, records);
  const log = readChatLog(m.id);
  const s = live.get(m.id);
  const firstUser = log.find((e) => e.t === "user");
  const last = log.at(-1);
  const message = log.findLast(e => (e.t === "user" || e.t === "text") && e.text.trim());
  const lastMessage = message && (message.t === "user" || message.t === "text")
    ? { at: message.at, text: message.text.slice(0, 240) } : undefined;
  const state = terminalId ? "working" : chatState(s?.state, log);
  const quota = chatQuota(m);
  return { id: m.id, terminalId, approval: chatApproval(m.id), worktree: m.worktree, autoPick: m.autoPick, lastMessage, originalOpenedBy: m.originalOpenedBy, handedOffTo: m.handedOffTo, role: m.role, level: m.level ?? (m.role === "head" ? 1 : levelOf(m.openedBy, readHierarchy())), openedBy: m.openedBy ?? null, agent: m.agent ?? "claude", cwd: m.cwd, model: m.model, effort: m.turnSettings?.effort ?? m.effort, mode: runMode(m), account: m.account, title: m.title ?? (firstUser && firstUser.t === "user" ? firstUser.text.slice(0, 80) : null), state, status: chatStatus(s, state, timeout), ...(quota ? {attention:"quota", quotaResetsAt_sec:quota.until_ms/1000} : {}), background: s?.background ?? 0, createdAt: m.createdAt, updatedAt: last?.at ?? m.createdAt, kind: "chat" as const };
};

/** One entry per chat using credentials for a turn, approval or background command. */
export function activeChatLoginKeys(): string[] {
  const keys: string[] = [];
  for (const [id, driver] of live) {
    if (!isBusy(driver) && !driver.background) continue;
    const meta = readChatMeta(id);
    if (!meta || meta.closed) continue;
    const agent = meta.agent ?? "claude";
    keys.push(meta.account ? `${agent}:${meta.account}` : agent);
  }
  return keys;
}

export function listChats() {
  const dir = chatDir();
  if (!existsSync(dir)) return [];
  const timeout = loadPolicy().stallMs;
  const records = readMeta();
  return readdirSync(dir)
    .filter((f) => f.endsWith(".meta.json"))
    .flatMap((f) => {
      const m = readChatMeta(f.slice(0, -".meta.json".length));
      return m && !m.closed ? [summary(m, timeout, records)] : [];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

const str = (v: unknown, name: string, max = 20000): string => {
  if (typeof v !== "string" || v.trim() === "") throw new ChatHttpError(400, `${name} must be a non-empty string`);
  if (v.length > max) throw new ChatHttpError(413, `${name} is too long`);
  return v;
};

export const IMAGE_NOTE = "Ảnh đính kèm (đọc bằng đường dẫn):";

/** Message text plus the uploaded images (by upload name) as absolute paths the agent can open. */
export function withImages(b: Record<string, unknown>): { text: string; paths: string[] } {
  const names = b.images === undefined ? [] : b.images;
  if (!Array.isArray(names) || names.length > 6) throw new ChatHttpError(400, "images must be a list of at most 6 upload names");
  const paths = names.map((n) => uploadPath(n) ?? "");
  if (paths.some((p) => !p)) throw new ChatHttpError(400, "unknown image, upload it again");
  const text = paths.length && (typeof b.text !== "string" || b.text.trim() === "") ? "Xem ảnh đính kèm." : str(b.text, "text");
  return { text: paths.length ? `${text}\n\n${IMAGE_NOTE}\n${paths.map((p) => `[ảnh] ${p}`).join("\n")}` : text, paths };
}

/** A chat that names no valid mode runs in auto (Huy 4/12). */
export const chatMode = (v: unknown): string => (typeof v === "string" && ["default", "acceptEdits", "plan", "auto"].includes(v) ? v : "auto");

/** Lets a chat be signed after it was opened (see signSessions). */
export const chatSignatures: OtherSessions = {
  read: (id) => readChatMeta(id),
  sign: (id, openedBy, level) => {
    const meta = readChatMeta(id);
    if (meta) writeFileSync(metaFile(id), JSON.stringify({ ...meta, openedBy, level }));
  },
};

/** History must not open a second writer for a dialog already owned by Baton. */
export function dialogForNative(agent: string, nativeId: string) {
  if (!existsSync(chatDir())) return null;
  for (const file of readdirSync(chatDir())) {
    if (!file.endsWith(".meta.json")) continue;
    const meta = readChatMeta(file.slice(0,-10));
    if (!meta || meta.closed || (meta.agent ?? "claude") !== agent) continue;
    if (agent === "claude" && (meta.nativeId ?? meta.id) === nativeId) return meta.id;
    const init = readChatLog(meta.id).findLast(e => e.t === "init" && e.seq > (meta.nativeAfter ?? 0));
    if (init?.t === "init" && init.sessionId === nativeId) return meta.id;
  }
  return null;
}

/** The persisted link survives core restarts and covers every tab. */
export function linkedTerminal(id: string, records = readMeta(), readOnly = false): string | null {
  for (const [terminal, record] of Object.entries(records)) {
    const link = record.dialog;
    if (!link || link.id !== id || (link.offset === undefined && record.ended)) continue;
    if (runningPane(terminal)) return terminal;
    if (readOnly || link.offset === undefined || !isAgent(record.agent)) continue;
    // Handles explicit close, CLI exit and restart. No await between ownership
    // check, import and driver recreation, even if two tabs post concurrently.
    releaseDriver(id);
    importTerminal(id, terminal, {agent:record.agent, cwd:record.cwd, home:record.home ?? null, nativeId:link.nativeId}, link.offset);
    delete link.offset;
    writeMeta(records);
    boardChanged("chats", "sessions");
  }
  return null;
}

function releaseDriver(id: string) {
  const driver = live.get(id);
  live.delete(id);
  driver?.close(); // SSE reconnects to a fresh driver with the updated backlog
}

function ensureDialogCanSend(id: string, forMessage = false): void {
  const meta = readChatMeta(id);
  if (meta?.closed) throw new ChatHttpError(409, "Hộp thoại đã đóng.");
  if (meta && (meta.agent ?? "claude") === "claude") {
    const policy = loadPolicy();
    const login = findLogin(policy, "claude", meta.account);
    if (!login && !meta.account && ownClaudeLoginDropped(policy.logins)) throw new ChatHttpError(409, policy.errors.find((e) => e.startsWith("Nick Claude chính")) ?? "Nick Claude chính đang đăng nhập bằng Tài khoản hạn chế quota.");
    if (!login || login.home !== (meta.home ?? null)) throw new ChatHttpError(409, "Tài khoản của hộp thoại đã thay đổi.");
    // On a quota stop sendMessage rechecks admission for the actual recipient.
    // Approvals always go to the old process and cannot use this path.
    if ((guardedClaude(login) || meta.guarded) && !(forMessage && meta.quotaAt)) {
      const pick = pickLogin("claude", meta.account ?? DEFAULT_ACCOUNT, policy, new Date(), meta.namedAccount === true, true);
      if (!pick.ok) throw new ChatHttpError(pick.status, pick.error);
    }
  }
  if (linkedTerminal(id)) throw new ChatHttpError(409, "Hội thoại đang mở trong Terminal. Hãy nhắn ở đó hoặc đóng Terminal để nhắn tại đây.");
}

function openDialogTerminal(id: string) {
  const meta = ID.test(id) && readChatMeta(id);
  if (!meta || meta.closed) throw new ChatHttpError(404, "Không tìm thấy hộp thoại.");
  const existing = linkedTerminal(id);
  if (existing) {
    unarchiveSession(existing);
    return { sessionId: existing };
  }
  const driver = live.get(id);
  if (driver && (isBusy(driver) || driver.background || pending.get(driver)?.length)) {
    throw new ChatHttpError(409, "Hộp thoại đang chạy. Chờ hết lượt hoặc bấm Dừng rồi mở Terminal.");
  }
  const agent = meta.agent ?? "claude";
  if (!isAgent(agent)) throw new ChatHttpError(400, "Không xác định được agent của hộp thoại.");
  const init = readChatLog(id).findLast(e => e.t === "init" && e.seq > (meta.nativeAfter ?? 0));
  if (init?.t !== "init" || typeof init.sessionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(init.sessionId)) {
    throw new ChatHttpError(409, "Chưa có mã hội thoại để nối lại. Hãy gửi tin trong hộp thoại trước.");
  }
  // A still-running print/app-server process holds the old turn in memory.
  ensureDialogCanSend(id);
  if (meta.handedOffTo) throw new ChatHttpError(409, "Phiên đã bàn giao.");
  const offset = transcriptOffset({agent, cwd:meta.cwd, home:meta.home, nativeId:init.sessionId});
  releaseDriver(id);
  const result = startSession({ agent, account: meta.account ?? DEFAULT_ACCOUNT, cwd: meta.cwd,
    mcp:meta.mcp, dialog: { id, offset, nativeId: init.sessionId, mode: runMode(meta), home: meta.home ?? null },
    model: meta.model, effort: meta.effort, title: meta.title, openedBy: meta.openedBy, role: meta.role,
    worktree: null, prompt: "", run: false });
  if (!result.ok) throw new ChatHttpError(result.status, result.error);
  boardChanged("chats", "sessions");
  return { sessionId: result.sessionId };
}

// Message ids the page attached (one per message, reused when Huy resends after a lost reply on a weak
// network). A resend of an accepted id is dropped. The last SENT_IDS_MAX per dialog are enough for that.
const sentIds = new WeakMap<Driver, Set<string>>();
const SENT_IDS_MAX = 200;
function rememberSent(s: Driver, clientId: string): void {
  const ids = sentIds.get(s) ?? new Set<string>();
  ids.add(clientId);
  if (ids.size > SENT_IDS_MAX) ids.delete(ids.values().next().value as string);
  sentIds.set(s, ids);
}

function enqueue(s: Driver, message: ChatMessage) {
  const queue = pending.get(s) ?? [];
  if (!isBusy(s) && queue.length === 0) {
    sendMessage(s, message);
    return { ok: true };
  }
  if (!isBusy(s)) sendNext(s);
  if (queue.length >= 20) throw new ChatHttpError(409, "Phiên đang có 20 tin chờ gửi");
  queue.push(message);
  pending.set(s, queue);
  queueChanged(s);
  return { ok: true, queued: true };
}

function dialogDefaults(agent: string, model: string | null, effort: Effort | undefined, role: unknown) {
  if (agent === "claude") return {
    model: model ?? (role === "review" ? CLAUDE_REVIEW_MODEL : CLAUDE_DEFAULT_MODEL),
    effort: effort ?? CLAUDE_DEFAULT_EFFORT,
  };
  if (agent === "antigravity") return { model: model ?? AGY_DEFAULT_MODEL };
  if (agent === "codex") return { model: model ?? CODEX_DEFAULT_MODEL, effort: effort ?? CODEX_DEFAULT_EFFORT };
  const copilot = model && model !== "fusion" ? model : COPILOT_DIALOG_DEFAULT_MODEL;
  return { model: copilot, ...(effort && !isCopilotFusionModel(copilot) ? { effort } : {}) };
}

function launch(meta: ChatMeta, prompt: string) {
  mkdirSync(chatDir(), { recursive: true });
  writeFileSync(metaFile(meta.id), JSON.stringify(meta));
  try {
    const driver = session(meta.id);
    if (prompt.trim()) driver.send(prompt);
  } catch (error) {
    live.get(meta.id)?.close();
    live.delete(meta.id);
    dropCheckpoints(meta.cwd, meta.id);
    unlinkSync(metaFile(meta.id));
    throw error;
  }
}

/** New work defaults to a dialog. Resuming a dialog in a terminal is a separate operation. */
export function startNewSession(input: StartInput, kind: "dialog" | "terminal" = "dialog", mode?: unknown) {
  return startSession({ ...input, dialogMode: chatMode(mode) }, kind === "terminal" ? undefined :
    (id, record, settings, login) => launchDialog(id, record, settings, login, mode, input.run, input.mcp ?? null));
}

export function closeHandoffTarget(id: string) {
  if (readChatMeta(id)) chatRoute("DELETE", "/api/chat/sessions/" + id, {});
  else closeSession(id, "handoff-failed");
}

export function launchDialog(id: string, record: Meta, settings: { model: string | null; effort: Effort | null }, login: Login, mode: unknown, run: boolean, mcp: string[] | null) {
  const { agent, cwd, title, prompt, openedBy, level, role, worktree, autoPick } = record;
  launch({ id, agent, cwd, namedAccount: record.namedAccount, guarded: guardedClaude(login), title: title ?? null, prompt, openedBy, level, role, worktree, autoPick, mcp,
    account: record.accountId ?? null, home: record.home ?? null, createdAt: record.createdAt_ms,
    mode: chatMode(mode), modeV: 2, ...dialogDefaults(agent, settings.model, settings.effort ?? undefined, role) },
    run ? prompt : "");
}

export function renameDialog(id: string, title: unknown): boolean {
  const meta = readChatMeta(id);
  if (!meta || meta.closed) return false;
  writeFileSync(metaFile(id), JSON.stringify({ ...meta, title: typeof title === "string" ? title.trim().slice(0,120) || null : null }));
  return true;
}

/** JSON routes under /api/chat; undefined means "not mine". */
export function chatRoute(m: string, p: string, b: Record<string, unknown>): unknown {
  if (!p.startsWith("/api/chat")) return undefined;
  if (m === "GET" && p === "/api/chat/sessions") return { sessions: listChats() };
  if (m === "POST" && p === "/api/chat/sessions") {
    const cwd = str(b.cwd, "cwd", 1000);
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new ChatHttpError(400, "cwd is not an existing directory");
    const account = typeof b.account === "string" && b.account ? b.account : null;
    const agent = typeof b.agent === "string" ? b.agent : "claude";
    const customAcp = !isAgent(agent) ? findAcpAgent(agent) : null;
    if (isAgent(agent)) {
      if (!DRIVERS[agent]) throw new ChatHttpError(400, `no chat driver for ${String(b.agent)}`);
      const namedAccount = b.agent === agent && account !== null && !b.autoPick;
      const pick = pickLogin(agent, account, loadPolicy(), new Date(), namedAccount, true);
      if (!pick.ok) throw new ChatHttpError(pick.status, pick.error);
      const model = typeof b.model === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(b.model) ? b.model : null;
      const effort = isEffort(b.effort) ? b.effort : undefined;
      const defaults = dialogDefaults(agent, model, effort, b.role);
      const mode = chatMode(b.mode);
      const openedBy = cleanOpenedBy(b.openedBy) ?? null;
      const level = b.role === "head" ? 1 : levelOf(openedBy, readHierarchy());
      if (level > MAX_LEVEL) throw new ChatHttpError(409, "tối đa 3 cấp");
      const meta: ChatMeta = { namedAccount, guarded: guardedClaude(pick.login), level, role: b.role === "head" || b.role === "review" ? b.role : undefined, openedBy, id: randomUUID(), agent, cwd, ...defaults, mode, modeV: 2, title: typeof b.title === "string" ? b.title.slice(0, 120) : null, account: pick.login.accountId, home: pick.login.home, createdAt: Date.now() };
      launch(meta, typeof b.prompt === "string" ? b.prompt : "");
      return { ok: true, kind: "dialog", sessionId: meta.id, level };
    }
    if (!customAcp || !customAcp.enabled) throw new ChatHttpError(400, `no chat driver for ${String(b.agent)}`);
    const model = typeof b.model === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(b.model) ? b.model : customAcp.model ?? null;
    const mode = chatMode(b.mode);
    const openedBy = cleanOpenedBy(b.openedBy) ?? null;
    const level = b.role === "head" ? 1 : levelOf(openedBy, readHierarchy());
    if (level > MAX_LEVEL) throw new ChatHttpError(409, "tối đa 3 cấp");
    const meta: ChatMeta = { level, role: b.role === "head" || b.role === "review" ? b.role : undefined, openedBy, id: randomUUID(), agent, cwd, model, mode, modeV: 2, title: typeof b.title === "string" ? b.title.slice(0, 120) : null, account: null, home: null, createdAt: Date.now() };
    launch(meta, typeof b.prompt === "string" ? b.prompt : "");
    return { ok: true, kind: "dialog", sessionId: meta.id, level };
  }
  const hit = /^\/api\/chat\/sessions\/([^/]+)(?:\/(messages|permission|interrupt|events|terminal|options))?$/.exec(p);
  if (!hit) throw new ChatHttpError(404, "not found");
  const [, id, act] = hit;
  if (!ID.test(id)) throw new ChatHttpError(404, "no such chat");
  if (m === "POST" && act === "terminal") return openDialogTerminal(id);
  if (m === "GET" && act === "options") {
    if (readChatMeta(id)?.closed) throw new ChatHttpError(404, "Không tìm thấy hộp thoại.");
    if (linkedTerminal(id)) return { options: null };
    const driver = session(id);
    return Promise.resolve(driver.dialogOptions?.()).then(options => ({ options: options ?? null }));
  }
  if (m === "GET" && !act) {
    const meta = readChatMeta(id);
    if (!meta) throw new ChatHttpError(404, "no such chat");
    const row = summary(meta);
    const driver = session(id);
    return { ...row, ...queueSnapshot(driver), events: driver.backlog(0) };
  }
  if (m === "POST" && act === "messages") {
    ensureDialogCanSend(id, true);
    const s = session(id);
    const message = withImages(b);
    const clientId = typeof b.clientId === "string" && b.clientId.length > 0 && b.clientId.length <= 100 ? b.clientId : null;
    if (clientId && sentIds.get(s)?.has(clientId)) return { ok: true, duplicate: true };
    const remember = <T,>(r: T): T => {
      if (clientId) rememberSent(s, clientId);
      return r;
    };
    if (b.settings === undefined) return remember(enqueue(s, message));
    return Promise.resolve(s.dialogOptions?.()).then(options => {
      if (!supportedTurn(options, b.settings)) throw new ChatHttpError(400, "Model hoặc effort không khả dụng cho hộp thoại này.");
      if (live.get(id) !== s) throw new ChatHttpError(409, "Hộp thoại đã đóng.");
      ensureDialogCanSend(id, true);
      if (clientId && sentIds.get(s)?.has(clientId)) return { ok: true, duplicate: true };
      return remember(enqueue(s, { ...message, settings: { model: b.settings.model, effort: b.settings.effort } }));
    });
  }
  if (m === "POST" && act === "permission") {
    if (b.seq !== undefined) {
      const request = chatApproval(id);
      if (!request || request.seq !== b.seq || request.reqId !== b.reqId) throw new ChatHttpError(409, "Yêu cầu duyệt đã đổi.");
    }
    if (b.allow === true) ensureDialogCanSend(id);
    const answers = b.answers;
    if (answers !== undefined && (answers === null || typeof answers !== "object" ||
        Array.isArray(answers) || Object.values(answers).some(value => typeof value !== "string"))) {
      throw new ChatHttpError(400, "answers must be a record of strings");
    }
    const ok = session(id).answer(str(b.reqId, "reqId", 200), b.allow === true, undefined, answers as Record<string, string> | undefined);
    if (!ok) throw new ChatHttpError(404, "no such pending request");
    return { ok: true };
  }
  if (m === "POST" && act === "interrupt") {
    const driver = session(id);
    if (pending.delete(driver)) queueChanged(driver);
    if (b.quotaGuard === true && readChatMeta(id)?.agent === "claude") {
      driver.close();
      return { ok:true };
    }
    return { ok: driver.interrupt() };
  }
  if (m === "DELETE" && !act) {
    if (linkedTerminal(id)) throw new ChatHttpError(409, "Hãy đóng Terminal trước khi đóng hộp thoại.");
    if (live.get(id)?.state === "waiting") boardChanged("approvals");
    live.get(id)?.close();
    live.delete(id);
    const meta = readChatMeta(id);
    if (meta) {
      dropCheckpoints(meta.cwd, id);
      writeFileSync(metaFile(id), JSON.stringify({ ...meta, closed: true }));
    }
    const pins = readSessionOrder();
    if (pins.includes(`chat:${id}`)) writeSessionOrder(pins.filter((x) => x !== `chat:${id}`));
    return { ok: true };
  }
  throw new ChatHttpError(404, "not found");
}

const seqOf = (v: unknown): number => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : 0);
/** Where a chat stream resumes: EventSource reconnects with its first `?since=` and the last id it saw in
 *  Last-Event-ID, so the later one wins (else each reconnect on a weak network replays the whole dialog). */
export function streamSince(query: string | null, lastEventId: string | string[] | undefined): number {
  return Math.max(seqOf(query), seqOf(lastEventId));
}

/** SSE: backlog since `?since=<seq>` then live events. A named `status` frame carries chatState on connect and
 *  after every state change, so a reload or reconnect never trusts an old `state` line from the log. */
export function chatStream(req: http.IncomingMessage, res: http.ServerResponse, id: string, since: number): void {
  const terminalId = linkedTerminal(id);
  const s = session(id);
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  const timeout = loadPolicy().stallMs;
  let stalled = false;
  const status = (): void => {
    const state = terminalId ? "working" : chatState(s.state, s.backlog(0));
    const status = chatStatus(s, state, timeout);
    stalled = status === "co-the-treo";
    res.write(`event: status\ndata: ${JSON.stringify({ state, status, terminalId, background: s.background ?? 0, ...queueSnapshot(s) })}\n\n`);
  };
  const write = (e: Stamped): void => {
    res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
    if (stalled || e.t === "state" || e.t === "turn_end" || e.t === "background") status();
    if (live.get(id) !== s) res.end(); // reconnect to the replacement driver
  };
  for (const e of s.backlog(since)) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
  status();
  const off = s.subscribe(write);
  const listeners = queueListeners.get(s) ?? new Set<() => void>();
  listeners.add(status);
  queueListeners.set(s, listeners);
  const ping = setInterval(() => {
    if (terminalId && !runningPane(terminalId)) return res.end();
    if (live.get(id) !== s) return res.end();
    if (!stalled && chatStatus(s, s.state, timeout) === "co-the-treo") status();
    // A named frame, not a comment: the page can see it and reopen a stream that went silent (weak network).
    res.write("event: ping\ndata: {}\n\n");
  }, 15_000);
  const done = (): void => {
    off();
    listeners.delete(status);
    clearInterval(ping);
  };
  req.on("close", done);
  res.on("close", done);
}

export function closeAllChats(): void {
  for (const s of live.values()) s.close();
  live.clear();
}

/** Live unanswered requests only. Never forward file contents or a whole tool payload. */
export function pendingPermissions(log: Stamped[]) {
  const pending = new Map<string, Extract<Stamped, { t: "permission" }>>();
  for (const e of log) {
    if (e.t === "user" || e.t === "turn_end") pending.clear();
    if (e.t === "permission") pending.set(e.reqId, e);
    if (e.t === "permission_done") pending.delete(e.reqId);
  }
  return pending;
}

export function dialogWorking(id: string, timeout: number): boolean {
  const driver = live.get(id);
  if (!driver || driver.state === "waiting") return false;
  return chatStatus(driver, driver.state, timeout) === "working" || !!driver.background;
}

export function* activeDialogTurns() {
  for (const [id, driver] of live) {
    if (driver.state === "working" || (driver.background && driver.state !== "waiting")) continue;
    const meta = readChatMeta(id);
    if (!meta || meta.closed || meta.handedOffTo) continue;
    yield { id, state: driver.state, log: driver.backlog(0), meta };
  }
}

export function chatApproval(id: string) {
  const driver = live.get(id);
  if (driver?.state !== "waiting") return null;
  const pending = pendingPermissions(driver.backlog(0));
  const first = pending.values().next().value;
  if (!first) return null;
  const details = [...pending.values()].map(e => {
    const input = e.input && typeof e.input === "object" ? e.input as Record<string, unknown> : {};
    const fields = ["command", "question", "title", "description", "reason", "file_path", "path", "grantRoot", "url", "pattern", "permissions", "questions"];
    const request = fields.flatMap(k => input[k] == null || input[k] === "" ? [] :
      [typeof input[k] === "string" ? input[k] : JSON.stringify(input[k])]);
    const preview = request.length ? e.tool + "(" + request.join(", ") + ")" : e.tool;
    return { preview, detail: [preview, ...(e.options ?? ["Cho phép", "Từ chối"])].join("\n") };
  });
  return { reqId: first.reqId, seq: first.seq, preview: details[0].preview, path: `/chat/${encodeURIComponent(id)}`, detail: details.map(d => d.detail).join("\n\n"), requestId: [...pending.keys()].join(",") };
}

/** Conductor adapter: structured chat status, expressed in the existing screen contract. */
export function chatScreen(id: string): string | null {
  const meta = readChatMeta(id);
  if (!meta || meta.closed) return null;
  const { state, background, attention } = summary(meta);
  if (attention === "quota" && state !== "working" && state !== "waiting" && !background) return "Usage limit reached.";
  return state === "waiting" ? "Waiting for your approval" : state === "working" || background > 0 ? "esc to interrupt" : state === "interrupted" ? "Error: chat interrupted" : "";
}
export function idleDialog(id: string): Driver {
  // C4 may release the old driver and import terminal events during this check.
  if (readChatMeta(id)?.closed || linkedTerminal(id))
    throw new ChatHttpError(409, "Hộp thoại đã đóng hoặc đang mở trong Terminal.");
  const driver = session(id);
  if (isBusy(driver) || driver.background || pending.get(driver)?.length)
    throw new ChatHttpError(409, "Hộp thoại đang chạy. Hãy chờ hết lượt.");
  return driver;
}
export function sendChatLine(id: string, text: string): void {
  ensureDialogCanSend(id, true);
  const s = session(id);
  if (isBusy(s)) throw new ChatHttpError(409, "agent is busy");
  sendMessage(s, { text, paths: [] });
}

/** A dialog is live between turns even if the CLI has exited. Only the latest
 * turn can count as finished. Never feed user/assistant prose to the TUI classifier. */
export function dialogSnapshot(meta: ChatMeta, timeout = loadPolicy().stallMs, records = readMeta(), readOnly = false) {
  const terminalId = linkedTerminal(meta.id, records, readOnly);
  const log = readChatLog(meta.id);
  const driver = live.get(meta.id);
  const state = terminalId ? "working" : chatState(driver?.state, log);
  const background = driver?.background ?? 0;
  const turn = log.slice(log.findLastIndex(e => e.t === "user") + 1);
  const result = turn.findLast(e => e.t === "turn_end");
  const approval = chatApproval(meta.id);
  const final = result?.result || turn.findLast((e): e is Extract<Stamped,{t:"text"}> => e.t === "text" && !e.local)?.text || turn.findLast(e => e.t === "error")?.message || "";
  const prompt = log.find(e => e.t === "user")?.text ?? meta.prompt ?? "";
  const working = state === "working" || background > 0;
  const quota = chatQuota(meta);
  const rowState = state === "waiting" ? "waiting" : working ? "working" : "idle";
  const row = {
    id: meta.id, terminalId, kind: "dialog", agent: meta.agent ?? "claude", accountId: meta.account,
    cwd: meta.cwd, worktree: meta.worktree, title: meta.title || prompt.slice(0,80), prompt,
    originalOpenedBy: meta.originalOpenedBy, handedOffTo: meta.handedOffTo,
    openedBy: meta.openedBy, role: meta.role, level: meta.level, autoPick: meta.autoPick,
    createdAt_ms: meta.createdAt, activityAt_ms: log.at(-1)?.at ?? meta.createdAt,
    live: !meta.closed, background, turnComplete: (state === "idle" || state === "closed") && !background && result?.ok === true,
    state: rowState,
    status: chatStatus(driver, state, timeout) === "co-the-treo" ? "co-the-treo" : rowState,
    ...(quota ? {quotaResetsAt_sec:quota.until_ms/1000} : {}),
    attention: state === "waiting" ? "approval" : quota ? "quota" : state === "interrupted" ? "error" : null,
    tail: (approval?.detail || final).split("\n").filter(Boolean).slice(-12),
  } as const;
  return { row, log, final };
}

export function dialogRows(options: { readOnly?: boolean; onReadError?: () => void } = {}) {
  if (!existsSync(chatDir())) return [];
  const timeout = loadPolicy().stallMs;
  const records = readMeta();
  return readdirSync(chatDir()).flatMap(file => {
    if (!file.endsWith(".meta.json")) return [];
    const meta = readChatMeta(file.slice(0,-10));
    if (!meta) {
      options.onReadError?.();
      return [];
    }
    if (meta.closed) return [];
    try {
      return [dialogSnapshot(meta, timeout, records, options.readOnly).row];
    } catch (error) {
      if (!options.onReadError) throw error;
      options.onReadError();
      return [];
    }
  });
}
