import { captureTurn, checkpoints, undo } from "./checkpoints.ts";
import { idleDialog } from "./chatRoutes.ts";
import { retryTerminal, watchQuota } from "./quotaWatchHost.ts";
import { createPhone } from "./ntfyHost.ts";
import { boardStream } from "./events.ts";
import { ChangesError, sessionChanges, sessionFileDiff } from "./changes.ts";
import { summarizeSessionChanges } from "./groqSummary.ts";
import { captureTimelinePoint, getTimelinePoint, listTimelinePoints, observeSessionState, summarizeTimelinePoint } from "./timeline.ts";
import { reportOwnerId } from "./reportOwner.ts";
import { inspectExternalHeads, focusExternalHead } from "./externalHeads.ts";
import { listAcpAgentsWithStatus, probeAcpBin, removeAcpAgent, upsertAcpAgent } from "./acpAgents.ts";
// Baton core: the ~16 endpoints web/ uses, over tmux, and nothing else. No framework, no runtime
// dependency: Node 24 (type stripping) and tmux are all it needs, on WSL or macOS alike.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AccountError, addAccount, busyWith, checkAccount, logoutAccount, openLogin, patchAccount, readPending, removeAccount, reorderAccounts } from "./accountAdmin.ts";
import { ACCOUNT_ID_RE, DEFAULT_ACCOUNT, quotaFile, type Login } from "./accounts.ts";
import { cachedCheck, logoutArgv, refreshStale } from "./identity.ts";
import { authorized, authRoute, isRemote, Limiter, OPEN_PATHS } from "./auth.ts";
import { mockups } from "./mockups.ts";
import { sendJson, serveStatic } from "./static.ts";
import { readBuildInfo } from "./buildInfo.ts";
import { AGENTS, isAgent, isEffort, type Agent, type Effort } from "./agents.ts";
import { agentStatus, autoPick, findLogin, isRole, loadPolicy, pickLogin, PolicyFileUnreadable, ROLES, updatePolicy, writePatch, type AutoPickRecord, type Patch } from "./policy.ts";
import { freshReading, maybeProbeAgy, maybeProbeCodex, readCache } from "./quota.ts";
import { sessionReport } from "./report.ts";
import { replyToChoice } from "./choiceReply.ts";
import { parseActivity, parseChoiceBox } from "./prompt.ts";
import { pubSnapshot } from "./pubSnapshot.ts";
import { classifyScreen, stateOf } from "./screen.ts";
import { claudeFinal } from "./transcript.ts";
import {
  activeRows,
  archiveSession,
  buildSessionHandoff,
  cleanupIdleSessions,
  closeSession,
  closeStaleArchived,
  existingDir,
  readMeta,
  readHierarchy,
  plannedWorktreeCwd,
  readSessionOrder,
  renameSession,
  cleanOpenedBy,
  signSessions,
  unarchiveSession,
  writeSessionOrder,
  type OpenedBy,
} from "./sessions.ts";
import * as tmux from "./tmux.ts";
import { agyTranscriptPage, transcriptPage } from "./transcript.ts";
import { getJob, recentJobs, startJob } from "./jobs.ts";
import { MAC_AGENTS, macJobState, recentMacJobs, startMacJob } from "./macJobs.ts";
import { dialogUsage, sessionUsage } from "./usage.ts";
import { checkChatStalls, startNewSession, closeHandoffTarget, dialogForNative, linkedTerminal, dialogRows, dialogSnapshot, renameDialog, activeChatLoginKeys, chatSignatures, readChatMeta, ChatHttpError, withImages, chatRoute, chatStream, streamSince, chatScreen, sendChatLine } from "./chatRoutes.ts";
import { uploadRoute } from "./uploads.ts";
import { historyResume, historyRoute, liveTranscriptPage, startHistory } from "./historyRoutes.ts";
import type { Conductor } from "./conductor.ts";
import { gate, hostConductor, reviewOrder } from "./conductorHost.ts";
import { checkHandoff, handoffHead, HandoffError, recoverHandoff, headTransfers } from "./headHandoff.ts";
import { Mailbox } from "./mailbox.ts";
import { answerPlan, listPlans, parsePlan, retirePlan, writePlan } from "./plans.ts";
import { validReportPath, listReports, openReport, finishReport, sweepReports } from "./sessionReports.ts";

type Json = Record<string, unknown> | unknown[];
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 1024 * 1024;
const PROMPT_MAX = 20_000;
const REPLY_MAX = 4000;
const choosing = new Set<string>();

export const KEY_BYTES: Record<string, string> = {
  enter: "\r",
  return: "\r",
  escape: "\x1b",
  esc: "\x1b",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  tab: "\t",
  "shift+tab": "\x1b[Z",
  btab: "\x1b[Z",
  space: " ",
  backspace: "\x7f",
  delete: "\x1b[3~",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  "ctrl+a": "\x01",
  "ctrl+c": "\x03",
  "ctrl+d": "\x04",
  "ctrl+e": "\x05",
  "ctrl+k": "\x0b",
  "ctrl+l": "\x0c",
  "ctrl+o": "\x0f",
  "ctrl+u": "\x15",
  "ctrl+w": "\x17",
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

class HttpError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** Host names the API answers to: loopback (any port) plus BATON_ALLOWED_HOSTS (comma list, e.g. the
 *  tailscale serve name). Anything else is a DNS-rebinding page pretending to be this host. */
export function hostAllowed(host: string | undefined, extra: string = process.env.BATON_ALLOWED_HOSTS ?? ""): boolean {
  if (!host) return false;
  const m = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d{1,5})?$/i.exec(host.trim());
  if (!m) return false;
  const name = m[1].toLowerCase();
  if (name === "localhost" || name === "127.0.0.1" || name === "[::1]") return true;
  return extra
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/:\d{1,5}$/, ""))
    .some((s) => s !== "" && s === name);
}

/** Writes only from this same host (the UI proxies with the Host it was asked under) or from tools
 *  that send no Origin (curl, agents). A web page elsewhere cannot drive an agent. */
export function writeAllowed(method: string, origin: string | undefined, host: string | undefined, fetchSite: string | undefined): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  if (fetchSite === "cross-site") return false;
  if (!origin) return fetchSite !== "same-site";
  if (!host) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.host !== "" && u.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (tooLarge) return reject(new HttpError(413, "body too large"));
      if (chunks.length === 0) return resolve({});
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reject(new HttpError(400, "body is not JSON"));
      }
      if (!isRecord(parsed)) return reject(new HttpError(400, "body must be a JSON object"));
      resolve(parsed);
    });
    req.on("error", reject);
  });
}

/** Ask every Codex and Antigravity login for its windows (throttled; costs no tokens). */
const probeCodexLogins = (): Promise<unknown> => Promise.all(loadPolicy().logins.codex.map((l) => maybeProbeCodex(l.home, quotaFile(l))));
const probeAgyLogins = (): Promise<unknown> => Promise.all(loadPolicy().logins.antigravity.map((l) => maybeProbeAgy(l.home, quotaFile(l))));
const probeAllLogins = (): Promise<unknown> => Promise.all([probeCodexLogins(), probeAgyLogins()]);

// Chỉ coi là phiên kiểm khi role:"review" hoặc tiêu đề bắt đầu bằng từ chỉ việc kiểm (hoặc ngay sau " - ").
// Không dò trong prompt để tránh chặn nhầm bản giao việc có câu nhắc tự kiểm / kiểm chéo.
const reviewTitle = /(?:^| - )(?:kiểm|review|nghiệm\s+thu)(?![\p{L}\p{M}\p{N}])/iu;
function sessionKind(value: unknown): "dialog" | "terminal" {
  if (value === undefined || value === "dialog") return "dialog";
  if (value === "terminal") return value;
  throw new HttpError(400, "kind must be terminal or dialog");
}

function isReviewSession(b: Record<string, unknown>): boolean {
  return b.role === "review" || (typeof b.title === "string" && reviewTitle.test(b.title.normalize("NFC").trim()));
}

function reviewerOptions(openedBy: OpenedBy, allowed?: readonly Agent[]): Agent[] {
  const parent = openedBy.sessionId ? readHierarchy()[openedBy.sessionId] : undefined;
  // Older chat metadata without an agent belongs to Claude. External callers only have a signature.
  const worker = parent ? parent.agent ?? "claude" : openedBy.agent.toLowerCase();
  return reviewOrder(loadPolicy().roleOrder.review, worker).filter(agent => !allowed || allowed.includes(agent));
}

/** The agent and account a new piece of work runs on. An agent the caller names is kept as it is;
 *  none, or "auto", lets Baton choose by role (worker, hard, review, head) and quota. */
/** forced: an account the route fills in itself (the Mac uses the agent's own login), not one named on purpose. */
async function chooseAgent(b: Record<string, unknown>, allowed?: readonly Agent[], forced?: string): Promise<{ agent: Agent; account: string | null; autoPick: AutoPickRecord | null }> {
  const review = b.role === "review";
  if (review) allowed = reviewerOptions(cleanOpenedBy(b.openedBy) ?? { agent: "" }, allowed);
  const automatic = b.agent == null || b.agent === "auto" || (review && b.agent === "");
  if (!automatic) {
    if (review && allowed && (!isAgent(b.agent) || !allowed.includes(b.agent))) {
      const reason = b.agent === "codex" ? "Codex không được kiểm hoặc nghiệm thu" : `Phiên kiểm không được dùng ${String(b.agent)}`;
      const next = autoPick("review", { agents: allowed });
      const hint = next.ok ? `Hãy chọn "${next.agent}" hoặc "auto" để dùng agent khác phiên mẹ.`
        : `Không còn agent nào đủ hạn mức. Hãy chọn "auto" khi ${allowed.join(" hoặc ")} có thể nhận việc.`;
      throw new HttpError(409, `${reason}. ${hint}`);
    }
    if (!isAgent(b.agent)) throw new HttpError(400, "unsupported agent");
    return { agent: b.agent, account: forced ?? readAccount(b.account), autoPick: null };
  }
  const role = b.role === undefined || b.role === null ? "worker" : b.role;
  if (!isRole(role)) throw new HttpError(400, `role must be one of ${ROLES.join(", ")}`);
  const account = forced ?? readAccount(b.account);
  if (role !== "review") await probeAllLogins();
  // a forced account still counts as named when the caller sent that same account
  const pick = autoPick(role, { agents: allowed, account, dialog: b.kind === "dialog", onPurpose: forced === undefined ? account !== null : readAccount(b.account) === forced });
  if (!pick.ok) {
    const error = role === "review" ? `Không còn agent độc lập nào đủ hạn mức để kiểm. ${pick.error}` : pick.error;
    throw new HttpError(pick.status, error, { blocked: pick.skips, autoPick: { role, considered: pick.considered } });
  }
  const { role: r, agent, key, reason, considered } = pick;
  return { agent, account: pick.login.accountId ?? DEFAULT_ACCOUNT, autoPick: { role: r, agent, key, reason, considered } };
}

function statusPayload(): Json {
  const policy = loadPolicy();
  const now = new Date();
  const all = AGENTS.flatMap((a) => policy.logins[a]);
  refreshStale(all);
  // live sessions per login key, from what the core remembers of each
  const live = new Set(tmux.listSessions().map((s) => s.id));
  const perKey = new Map<string, number>();
  for (const [id, m] of Object.entries(readMeta())) {
    if (!live.has(id)) continue;
    const key = m.accountId ? `${m.agent}:${m.accountId}` : m.agent;
    perKey.set(key, (perKey.get(key) ?? 0) + 1);
  }
  for (const key of activeChatLoginKeys()) perKey.set(key, (perKey.get(key) ?? 0) + 1);
  const panes = tmux.loginPanes();
  const pane = (key: string): string | null => panes.find((p) => p.login === key && !p.dead)?.id ?? null;
  const identity = (l: Login): { email?: string; plan?: string } | null => {
    const c = cachedCheck(l);
    return c?.loggedIn ? { email: c.email, plan: c.plan } : null;
  };
  const agents = all.map((l) => ({ ...agentStatus(l.agent, policy.rules, now, l), identity: identity(l), canLogout: logoutArgv(l) !== null, activeSessions: perKey.get(l.key) ?? 0, loginPane: pane(l.key) }));
  let pendingAccounts: unknown[] = [];
  try {
    pendingAccounts = readPending().map((p) => ({ ...p, loginState: "pending", loginPane: pane(p.key) }));
  } catch {
    // an unreadable file already shows as an error on every write
  }
  return {
    order: [...AGENTS],
    headOrder: policy.headOrder,
    agents,
    pendingAccounts,
    autoArchiveIdleMinutes: policy.autoArchiveIdleMinutes,
    ...(policy.errors.length ? { configErrors: policy.errors } : {}),
  };
}

/** `/api/accounts/:agent/:id…` → its agent and id. */
function accountPath(rawAgent: string, rawId: string): { agent: Agent; id: string } {
  const agent = decodeURIComponent(rawAgent);
  const id = decodeURIComponent(rawId);
  if (!isAgent(agent)) throw new HttpError(400, "unsupported agent");
  if (!ACCOUNT_ID_RE.test(id)) throw new HttpError(400, "invalid account id");
  return { agent, id };
}

/** One login's status after a change to it. */
const loginStatus = (login: Login): Json => agentStatus(login.agent, loadPolicy().rules, new Date(), login) as unknown as Json;

/** The `account` of a request that starts work: null (not given) lets Baton choose. */
function readAccount(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !ACCOUNT_ID_RE.test(raw)) throw new HttpError(400, "account must be an account id, or \"default\"");
  return raw;
}

/** The login a setting is for: no `account` means the agent's own. */
function settingLogin(agent: Agent, raw: unknown): Login {
  const account = readAccount(raw);
  const login = findLogin(loadPolicy(), agent, account);
  if (!login) throw new HttpError(404, `no ${agent} account "${account}"`);
  return login;
}

/** The default logins' windows; each account's are on its row of /api/baton/status. */
function rateLimitsPayload(): Json {
  void probeAllLogins();
  const c = freshReading("claude");
  const x = freshReading("codex");
  const a = freshReading("antigravity");
  return {
    claude: c?.limits ?? null,
    codex: x?.limits ?? null,
    antigravity: a?.limits ?? null,
    probing: false,
    claudeReportedAt_ms: c?.reportedAt_ms ?? null,
    codexReportedAt_ms: x?.reportedAt_ms ?? null,
    antigravityReportedAt_ms: a?.reportedAt_ms ?? null,
  };
}

function readWorktree(raw: unknown): { task: string; base: string } | null {
  if (raw === undefined || raw === null || raw === false) return null;
  if (raw === true) return { task: "baton-worker", base: "HEAD" };
  if (typeof raw === "string" && raw.trim() && raw.length <= 120) return { task: raw.trim(), base: "HEAD" };
  if (isRecord(raw) && typeof raw.task === "string" && raw.task.trim()) {
    const base = raw.base === undefined ? "HEAD" : raw.base;
    if (typeof base === "string" && /^[A-Za-z0-9._/-]{1,120}$/.test(base) && !base.startsWith("-")) return { task: raw.task.trim().slice(0, 120), base };
  }
  throw new HttpError(400, "worktree must be true, a task name, or { task, base? }");
}

export interface TypeOptions {
  /** Default true: send Enter after typing. Set false to type `/` or partial text without submitting. */
  submit?: boolean;
  /** Bypass bracketed paste. Auto-enabled for `/` slash commands and submit=false so CLIs open/run commands. */
  raw?: boolean;
}

function switchedLogin(id: string, text: string): boolean {
  const outcome = retryTerminal(id, text);
  if (outcome === "blocked") throw new HttpError(409, "No safe login switch available after quota limit");
  return outcome === "sent";
}

function terminalTurn(id: string) {
  const meta = readMeta()[id];
  if (!meta || meta.ended) return;
  tmux.setTerminalNotice(id);
  captureTurn(meta.cwd, id);
}

async function typeLine(id: string, text: string, opts: TypeOptions = {}): Promise<void> {
  const submit = opts.submit !== false;
  // Pasted text is ignored in the Codex updater. The trailing Enter would
  // install a new CLI on the host. Leave explicit key navigation available.
  const rejectUpdater = () => {
    const screen = tmux.capture(id, {maxAgeMs:0}) ?? "";
    if (screen.includes("Update now") && screen.includes("@openai/codex") && /enter continue.*esc skip/i.test(screen))
      throw new HttpError(409, "Codex đang hỏi cập nhật. Hãy chọn trước khi gửi tin.");
  };
  if (submit) rejectUpdater();
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/\r\n?|\n/g, " ").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  const safe = submit ? cleaned.trim() : cleaned;
  if (!safe) throw new HttpError(400, "text has nothing to type");
  const isSlash = safe.trimStart().startsWith("/");
  const raw = opts.raw ?? (isSlash || !submit);
  if (submit && !raw && switchedLogin(id, safe)) return;
  const payload = raw ? safe : `\x1b[200~${safe}\x1b[201~`;
  if (!tmux.sendLiteral(id, payload)) throw new HttpError(409, `session ${id} has no terminal`);
  if (submit) {
    await new Promise((r) => setTimeout(r, isSlash ? 200 : 150));
    rejectUpdater();
    terminalTurn(id);
    // A Git snapshot may take long enough for the updater to appear.
    rejectUpdater();
    if (!tmux.sendLiteral(id, "\r")) throw new HttpError(409, `session ${id} has no terminal`);
  }
}

function requireId(raw: string): string {
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "invalid session id");
  }
  if (!ID_RE.test(id)) throw new HttpError(400, "invalid session id");
  return id;
}

const SIGN_HOW = 'openedBy:{agent:"<tên agent hoặc công cụ>", sessionId:"<id phiên của bạn>", name:"<tên nhóm, tuỳ chọn>", note?} (docs/DIEU-PHOI.md)';

function readSignature(raw: unknown): OpenedBy {
  const signed = cleanOpenedBy(raw);
  if (!signed) throw new HttpError(400, `openedBy không hợp lệ, gửi ${SIGN_HOW}`);
  return signed;
}

/** Who opens a session. A browser sends Origin and that is Huy at the board; everyone else signs
 *  or is refused, so no session shows up with an unknown opener. */
function signatureOf(req: http.IncomingMessage, raw: unknown): OpenedBy {
  if (raw !== undefined && raw !== null) return readSignature(raw);
  if (req.headers.origin) return { agent: "Huy" };
  throw new HttpError(400, `thiếu chữ ký: mở phiên phải gửi ${SIGN_HOW}`);
}

async function sendBoardMail(req: http.IncomingMessage, mailbox: Mailbox, id: string, b: Record<string, unknown>, exact = false) {
  if (!req.headers.origin) throw new HttpError(403, "Chỉ gửi thao tác này từ bảng Baton");
  if (!id.trim() || id.length > 80) throw new HttpError(400, "Mã phiên không hợp lệ");
  if (typeof b.text !== "string" || b.text.length > REPLY_MAX) throw new HttpError(400, "Tin nhắn tối đa 4000 ký tự.");
  const message = withImages(b).text;
  if (exact) {
    // A mockup decision belongs only to the recipient the viewer confirmed.
    const target = mailbox.summary(id);
    if (target.retired || target.handedOffTo) throw new HttpError(409, "Phiên nhận đã thay đổi. Kiểm tra lại trước khi gửi.");
  } else {
    id = mailbox.destination(id);
  }
  const direct = b.terminal === true;
  if (direct) await sendSessionLine(requireId(id), message, true);
  return { ok: true, ...mailbox.append(id, "huy", message.trim(), direct && mailbox.destination(id) === id) };
}

async function route(req: http.IncomingMessage, url: URL, conductor: Conductor, mailbox: Mailbox): Promise<Json> {
  const m = req.method ?? "GET";
  const p = url.pathname;
  let hit: RegExpExecArray | null;

  if (m === "GET" && p === "/api/session-reports") {
    return listReports(url.searchParams.get("archive") === "1").catch(() => {
      throw new HttpError(503, "Không tải được danh sách báo cáo.");
    });
  }
  if (m === "POST" && (p === "/api/session-reports/open" || p === "/api/session-reports/done")) {
    const { path } = await readBody(req);
    const open = p.endsWith("/open");
    if (!validReportPath(path, open)) throw new HttpError(400, "Đường dẫn báo cáo không hợp lệ.");
    if (open) return openReport(path).catch(() => { throw new HttpError(503, "Không mở được báo cáo."); });
    const count = await finishReport(path).catch(() => { throw new HttpError(503, "Không lưu trữ được báo cáo."); });
    if (count) throw new HttpError(409, `Còn ${count} ghi chú chưa xử lý`, { pendingNotes: count });
    return { ok: true };
  }

  if (m === "GET" && p === "/api/health") return { ok: true, core: true, socket: tmux.SOCKET };
  if (m === "GET" && p === "/api/build-info") {
    const info = readBuildInfo();
    if (!info) throw new HttpError(404, "no build info yet");
    return info;
  }
  if (m === "GET" && p === "/api/pub/snapshot") return pubSnapshot();
  if (m === "GET" && p === "/api/rate-limits") return rateLimitsPayload();
  if (m === "GET" && p === "/api/baton/status") {
    await probeAllLogins();
    return statusPayload();
  }
  if (m === "GET" && p === "/api/tmux/sessions") {
    const includeArchived = ["1", "true"].includes(url.searchParams.get("includeArchived") ?? "");
    const sessions = activeRows().filter((s) => s.live && (includeArchived || !s.archived));
    return { sessions: sessions.map((s) => ({ key: s.id, cwd: s.cwd, agent: s.agent, idleSeconds: s.idleSeconds ?? 0, attached: s.onScreen })) };
  }
  if (m === "GET" && p === "/api/sessions/order") {
    const live = new Set(tmux.listSessions().map((s) => s.id));
    return { order: readSessionOrder().filter((id) => live.has(id) || id.startsWith("chat:")) };
  }
  if (m === "GET" && p === "/api/sessions/unplaced") return { sessions: [] };
  if (m === "GET" && p === "/api/plans") return { plans: listPlans() };
  if (m === "GET" && p === "/api/external-heads") {
    const policy = loadPolicy();
    const all = [...activeRows(Date.now(), { autoArchiveIdleMinutes: policy.autoArchiveIdleMinutes }), ...dialogRows()];
    const internalIds = new Set(all.map((s) => s.id));
    const refs = new Map<string, { sessionId: string; agent: string; name?: string | null }>();
    for (const s of all) {
      if ("archived" in s && s.archived) continue;
      const ob = s.openedBy;
      if (!ob?.sessionId || internalIds.has(ob.sessionId) || refs.has(ob.sessionId)) continue;
      refs.set(ob.sessionId, { sessionId: ob.sessionId, agent: ob.agent, name: ob.name });
    }
    return { heads: inspectExternalHeads([...refs.values()]) as unknown as Json };
  }
  if (m === "POST" && p === "/api/external-heads/focus") {
    const body = await readBody(req);
    const agent = typeof body.agent === "string" ? body.agent : undefined;
    const profileName = typeof body.profileName === "string" ? body.profileName : undefined;
    const title = typeof body.title === "string" ? body.title : undefined;
    return focusExternalHead({ agent, profileName, title }) as unknown as Json;
  }
  if (m === "GET" && p === "/api/acp-agents") {
    return { agents: listAcpAgentsWithStatus() as unknown as Json };
  }
  if (m === "POST" && p === "/api/acp-agents") {
    const body = await readBody(req);
    const res = upsertAcpAgent(body as Record<string, unknown>);
    if (!res.ok) throw new HttpError(400, res.error);
    return { ok: true, agent: res.entry as unknown as Json };
  }
  if (m === "POST" && p === "/api/acp-agents/probe") {
    const body = await readBody(req);
    const bin = typeof body.bin === "string" ? body.bin : "";
    return probeAcpBin(bin) as unknown as Json;
  }
  if (m === "DELETE" && (hit = /^\/api\/acp-agents\/([^/]+)$/.exec(p))) {
    const id = decodeURIComponent(hit[1]);
    if (!removeAcpAgent(id)) throw new HttpError(404, "Không tìm thấy agent ACP.");
    return { ok: true, id };
  }
  if (m === "GET" && p === "/api/conductor") {
    const graph = readHierarchy(), transfers = headTransfers();
    return { boards: conductor.list().map(board => ({ ...board, ownerHead: reportOwnerId(board.head, graph, transfers) })) as unknown as Json };
  }
  if (m === "GET" && p === "/api/grid-layout") return { layout: { cells: [] } };
  if (m === "GET" && p === "/api/sessions/active") {
    const policy = loadPolicy();
    const all = activeRows(Date.now(), { autoArchiveIdleMinutes: policy.autoArchiveIdleMinutes });
    for (const r of all) {
      if (!r.archived && r.live) {
        const hint = r.tail?.filter(Boolean).slice(-1)[0] ?? r.prompt ?? r.title;
        observeSessionState(r.id, r.state, r.cwd, hint);
      }
    }
    const archivedCount = all.filter((r) => r.archived).length;
    const includeArchived = url.searchParams.get("includeArchived") === "1" || url.searchParams.get("includeArchived") === "true";
    const archivedOnly = url.searchParams.get("archived") === "1" || url.searchParams.get("archived") === "true";
    const rows = archivedOnly ? all.filter((r) => r.archived) : includeArchived ? all : all.filter((r) => !r.archived);
    const detail = url.searchParams.get("detail") === "1" || url.searchParams.get("detail") === "true";
    const dialogs = archivedOnly || url.searchParams.get("kind") === "terminal" ? [] : dialogRows();
    const sessions = detail ? rows : rows.map(({ live: _l, attention: _a, quotaResetsAt_sec: _q, tail: _t, interactiveMenu: _m, prompt: _p, activity: _y, ...rest }) => rest);
    // Keep the screen and the state used to draw an approval together. Same cap as the board.
    if (detail && url.searchParams.get("screens") === "1") {
      const visible = rows.slice(0, 16);
      const screens = tmux.captureMany(visible.filter(r => r.live).map(r => r.id), { ansi: true });
      for (const r of visible) if (!r.live) screens.set(r.id, tmux.endedScreen(r.id, { ansi: true }) ?? "");
      return { sessions: [...rows, ...dialogs], archivedCount, screens: Object.fromEntries(screens), order: readSessionOrder() };
    }
    return {
      sessions: [...sessions, ...(detail ? dialogs : dialogs.map(({prompt,tail,live,attention,...rest})=>rest))],
      archivedCount,
    };
  }
  if (m === "GET" && p === "/api/activity") {
    const ids = [...new Set((url.searchParams.get("ids") ?? "").split(",").filter((x) => ID_RE.test(x)))].slice(0, 32);
    const screens = tmux.captureMany(ids);
    const out: Record<string, { working: boolean; waiting: boolean; event: string | null }> = {};
    for (const id of ids) {
      const st = classifyScreen(chatScreen(id) ?? screens.get(id) ?? "");
      const event = st.attention === "approval" ? "PermissionRequest" : st.attention === "quota" ? "QuotaReached" : st.attention === "error" ? "StopFailure" : null;
      out[id] = { working: st.busy, waiting: st.attention === "approval", event };
    }
    return out;
  }
  if (m === "GET" && (hit = /^\/api\/terminal\/([^/]+)\/screen$/.exec(p))) {
    const id = requireId(hit[1]);
    const chat = readChatMeta(id);
    if (chat) {
      const {row, final} = dialogSnapshot(chat);
      return { screen: row.attention ? row.tail.join("\n") : final, live: row.live };
    }
    const rawHist = Number(url.searchParams.get("history"));
    const history = Number.isFinite(rawHist) && rawHist > 0 ? Math.min(Math.floor(rawHist), 5000) : 0;
    const ansi = url.searchParams.get("ansi") === "1";
    const screen = tmux.capture(id, { ansi, history });
    if (screen === null) {
      // The agent exited: show the last screen the pane-died hook saved, with its record.
      const ended = readMeta()[id];
      if (!ended) throw new HttpError(404, "no such session on this host");
      const saved = tmux.endedScreen(id, { ansi, history });
      return { screen: saved ?? "", saved: saved !== null, live: false, ended: (ended.ended ?? { at_ms: null, cause: "tmux-gone", detectedAt_ms: Date.now() }) as unknown as Json };
    }
    return { screen: tmux.withNotice(id, screen) };
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/usage$/.exec(p))) {
    const id = requireId(hit[1]);
    const meta = readMeta()[id];
    const live = meta ? undefined : tmux.listSessions().find((s) => s.id === id);
    const chat = readChatMeta(id);
    if (chat) {
      const usage = dialogUsage(chat, dialogSnapshot(chat).log);
      if (!usage) throw new HttpError(404, "no usage record for this session");
      return { sessionId:id, agent: chat.agent ?? "claude", accountId: chat.account, ...usage };
    }
    const agent = meta?.agent ?? live?.agent ?? tmux.sessionAgent(id);
    const u = sessionUsage(meta?.dialog?.nativeId ?? id, agent, meta?.cwd ?? live?.cwd ?? null, meta?.createdAt_ms ?? 0, meta?.home ?? null);
    if (!u) throw new HttpError(404, "no usage record for this session");
    return { sessionId: id, agent, accountId: meta?.accountId ?? null, ...u };
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/report$/.exec(p))) {
    const report = sessionReport(requireId(hit[1]));
    if (!report) throw new HttpError(404, "no such session on this host");
    return report as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/handoff$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const chat = readMeta()[id] ? null : readChatMeta(id);
    const handoff = buildSessionHandoff(id, chat);
    if (!handoff) throw new HttpError(404, "no such session on this host");
    return handoff as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/changes$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const meta = readMeta()[id];
    const chat = meta ? null : readChatMeta(id);
    const cwd = meta?.worktree?.path ?? meta?.cwd ?? chat?.cwd ?? tmux.listSessions().find((s) => s.id === id)?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    return sessionChanges(cwd, id) as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/changes\/diff$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const meta = readMeta()[id];
    const chat = meta ? null : readChatMeta(id);
    const cwd = meta?.worktree?.path ?? meta?.cwd ?? chat?.cwd ?? tmux.listSessions().find((s) => s.id === id)?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    return sessionFileDiff(cwd, id, url.searchParams.get("path") ?? "") as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/changes\/summary$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const meta = readMeta()[id];
    const chat = meta ? null : readChatMeta(id);
    const cwd = meta?.worktree?.path ?? meta?.cwd ?? chat?.cwd ?? tmux.listSessions().find((s) => s.id === id)?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    const refresh = url.searchParams.get("refresh") === "1";
    return (await summarizeSessionChanges(cwd, id, { refresh })) as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/timeline$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const meta = readMeta()[id];
    const chat = meta ? null : readChatMeta(id);
    const cwd = meta?.worktree?.path ?? meta?.cwd ?? chat?.cwd ?? tmux.listSessions().find((s) => s.id === id)?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    return { sessionId: id, cwd, points: listTimelinePoints(id) } as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/timeline\/([^/]+)$/.exec(p))) {
    let raw: string;
    let pointId: string;
    try {
      raw = decodeURIComponent(hit[1]);
      pointId = decodeURIComponent(hit[2]);
    } catch {
      throw new HttpError(400, "invalid session or point id");
    }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const point = getTimelinePoint(id, pointId);
    if (!point) throw new HttpError(404, "no such timeline point");
    return { sessionId: id, point } as unknown as Json;
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)\/final$/.exec(p))) {
    const id = requireId(hit[1]);
    const chat = readChatMeta(id);
    if (chat) return { sessionId: id, agent: chat.agent ?? "claude", final: dialogSnapshot(chat).final };
    const meta = readMeta()[id];
    const live = tmux.listSessions().find((x) => x.id === id);
    const cwd = meta?.cwd ?? live?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    const agent = meta?.agent ?? live?.agent ?? tmux.sessionAgent(id);
    return { sessionId: id, agent, final: agent === "claude" ? claudeFinal(meta?.dialog?.nativeId ?? id, cwd, meta?.home ?? null) : "" };
  }
  if (m === "GET" && (hit = /^\/api\/session\/([^/]+)$/.exec(p))) {
    const id = requireId(hit[1]);
    const chat = readChatMeta(id);
    const prompt = chat ? dialogSnapshot(chat).row.prompt : readMeta()[id]?.prompt;
    return prompt === undefined ? {} : { lastPrompt: prompt.split("\n")[0].slice(0,200) };
  }
  if (m === "GET" && p === "/api/transcript/view") {
    const id = url.searchParams.get("session") ?? "";
    const meta = ID_RE.test(id) ? readMeta()[id] : undefined;
    const live = ID_RE.test(id) && (!meta || !url.searchParams.get("cwd")) ? tmux.listSessions().find((s) => s.id === id) : undefined;
    const cwd = url.searchParams.get("cwd") ?? meta?.cwd ?? live?.cwd ?? null;
    const agent = meta?.agent ?? live?.agent ?? (ID_RE.test(id) ? tmux.sessionAgent(id) : null);
    if (cwd && (agent === "codex" || agent === "copilot")) return (await liveTranscriptPage(agent, cwd, meta ? meta.createdAt_ms - 10_000 : Date.now() - 6 * 3_600_000, url.searchParams.get("older"), meta?.dialog?.nativeId)) as unknown as Json;
    if (cwd && agent === "antigravity") return agyTranscriptPage(cwd, meta ? meta.createdAt_ms - 10_000 : Date.now() - 6 * 3_600_000, url.searchParams.get("older"), meta?.home ?? null, meta?.dialog?.nativeId) as unknown as Json;
    return transcriptPage(meta?.dialog?.nativeId ?? id, cwd, agent, url.searchParams.get("older"), meta?.home ?? null) as unknown as Json;
  }

  const b = m === "GET" ? {} : await readBody(req);
  if ((m === "GET" || m === "POST") && (hit = /^\/api\/session\/([^/]+)\/undo$/.exec(p))) {
    const id = requireId(hit[1]);
    const chat = readChatMeta(id);
    const meta = chat ?? readMeta()[id];
    if (!meta?.cwd) throw new HttpError(404, "Không tìm thấy phiên.");
    const { to, dryRun } = b;
    if ((to !== undefined && (typeof to !== "number" || !Number.isSafeInteger(to) || to < 1)) ||
        (dryRun !== undefined && typeof dryRun !== "boolean") ||
        Object.keys(b).some(k => k !== "to" && k !== "dryRun")) throw new HttpError(400, "Cần số mốc dương và dryRun kiểu boolean.");
    const ensureIdle = () => {
      if (chat) { idleDialog(id); return; }
      const screen = tmux.capture(id, { ansi: true, maxAgeMs: 0 });
      if (screen === null || !tmux.runningPane(id) || readMeta()[id]?.ended) throw new HttpError(409, "Terminal đã đóng hoặc không đọc được.");
      const state = classifyScreen(screen);
      if (state.busy || state.interactiveMenu || state.attention === "approval" ||
          parseActivity(screen, state).kind === "background" || pendingMessages.has(id) || choosing.has(id))
        throw new HttpError(409, "Phiên đang chạy. Hãy chờ hết lượt.");
    };
    try {
      if (m === "GET") return { sessionId: id, checkpoints: checkpoints(meta.cwd, id) };
      const result = await undo(meta.cwd, id, to, dryRun === true, ensureIdle);
      if (result.message) {
        if (chat) idleDialog(id).notice(result.message);
        else tmux.setTerminalNotice(id, result.message);
      }
      return { sessionId: id, ...result };
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : String(error));
    }
  }
  if (m === "POST" && (hit = /^\/api\/session\/([^/]+)\/timeline$/.exec(p))) {
    let raw: string;
    try { raw = decodeURIComponent(hit[1]); } catch { throw new HttpError(400, "invalid session id"); }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const meta = readMeta()[id];
    const chat = meta ? null : readChatMeta(id);
    const cwd = meta?.worktree?.path ?? meta?.cwd ?? chat?.cwd ?? tmux.listSessions().find((s) => s.id === id)?.cwd ?? null;
    if (!cwd) throw new HttpError(404, "no such session on this host");
    const label = typeof b.label === "string" ? b.label : undefined;
    const res = captureTimelinePoint(cwd, id, { trigger: "manual", label, force: b.force === true });
    return { sessionId: id, ...res } as unknown as Json;
  }
  if (m === "POST" && (hit = /^\/api\/session\/([^/]+)\/timeline\/([^/]+)\/summarize$/.exec(p))) {
    let raw: string;
    let pointId: string;
    try {
      raw = decodeURIComponent(hit[1]);
      pointId = decodeURIComponent(hit[2]);
    } catch {
      throw new HttpError(400, "invalid session or point id");
    }
    const id = requireId(raw.startsWith("chat:") ? raw.slice(5) : raw);
    const res = await summarizeTimelinePoint(id, pointId, { refresh: b.refresh === true });
    if (!res) throw new HttpError(404, "no such timeline point");
    return { sessionId: id, ...res } as unknown as Json;
  }
  if (m === "POST" && (hit = /^\/api\/head\/([^/]+)\/handoff$/.exec(p))) {
    const from = requireId(hit[1]);
    if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > 20000)) throw new HttpError(400, "note phải là chữ, tối đa 20000 ký tự");
    const signed = signatureOf(req, b.openedBy);
    const board = Boolean(req.headers.origin);
    checkHandoff(from, signed, board);
    if (b.sessionId !== undefined && (b.agent !== undefined || b.account !== undefined)) throw new HttpError(400, "Chọn sessionId hoặc agent/account");
    let to: string;
    let created = false;
    if (b.sessionId !== undefined) {
      to = requireId(String(b.sessionId));
      if (!tmux.hasSession(to) && chatScreen(to) === null) throw new HttpError(409, "Phiên đích không còn hoạt động");
    } else {
      const kind = sessionKind(b.kind);
      const chosen = await chooseAgent({ ...b, role: "head", kind });
      checkHandoff(from, signed, board);
      const source = readMeta()[from] ?? readChatMeta(from);
      const cwd = existingDir(typeof b.cwd === "string" ? b.cwd : source?.cwd ?? "");
      if (!cwd) throw new HttpError(400, "cwd phải là thư mục đang có (bắt buộc khi gọi ngoài Baton)");
      const r = startNewSession({agent:chosen.agent, account:chosen.account, cwd, prompt:"Bàn giao nhạc trưởng", run:false, worktree:null, role:"head", openedBy:{...signed,sessionId:from}, title:typeof b.title === "string" ? b.title : "Baton - Điều phối", autoPick:chosen.autoPick}, kind);
      if (!r.ok) throw new HttpError(r.status, r.error);
      to = r.sessionId;
      created = true;
    }
    let result;
    try { result = handoffHead(from, to, signed, board, mailbox, conductor, typeof b.note === "string" ? b.note : ""); }
    catch (e) { if (created) closeHandoffTarget(to); throw e; }
    const transport = readChatMeta(to) ? {kind:"dialog"} : {kind:"terminal",fallbackReason:readMeta()[to]?.fallbackReason};
    try { await sendSessionLine(to, `Bạn là nhạc trưởng mới. Đọc toàn bộ brief bàn giao tại ${result.briefPath}, rồi tiếp tục điều phối. Ký phiên con bằng BATON_SESSION_ID của chính bạn.`); return {...result, ...transport, briefDelivered:true}; }
    catch (e) { return {...result, ...transport, briefDelivered:false, deliveryError:String(e)}; }
  }

  if ((hit = /^\/api\/mailbox\/([^/]+)(?:\/(send|reply|receive|ack|profile|retire))?$/.exec(p))) {
    const id = decodeURIComponent(hit[1]);
    const op = hit[2];
    if (m === "POST" && op === "send") return sendBoardMail(req, mailbox, id, b);
    if (!id.trim() || id.length > 80) throw new HttpError(400, "Mã phiên không hợp lệ");
    if (m === "GET" && !op) return {
      ...mailbox.summary(id),
      ...(url.searchParams.has("summary") ? {} : { messages: mailbox.messages(id) }),
    };
    if (m !== "POST" || !op) throw new HttpError(405, "Phương thức không hợp lệ");
    if (["profile", "retire"].includes(op) && !req.headers.origin) throw new HttpError(403, "Chỉ gửi thao tác này từ bảng Baton");
    if (op !== "ack" && op !== "receive" && mailbox.transferredTo(id)) throw new HttpError(409, "Phiên đã bàn giao");
    if (op === "profile") {
      if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 60 || !isAgent(b.mascot)) throw new HttpError(400, "Tên hoặc linh vật không hợp lệ");
      mailbox.profile(id, b.name.trim(), b.mascot);
    } else if (op === "retire") {
      retirePlan(id);
      mailbox.retire(id);
    } else if (op === "receive") {
      if (b.via !== "listen" && b.via !== "hook") throw new HttpError(400, "via must be listen or hook");
      return mailbox.receive(id, b.via);
    } else if (op === "ack") {
      if (typeof b.receipt !== "string" || !ID_RE.test(b.receipt)) throw new HttpError(400, "invalid receipt");
      mailbox.ack(id, b.receipt);
    } else {
      if (typeof b.text !== "string" || b.text.length > REPLY_MAX || !b.text.trim()) throw new HttpError(400, "Tin nhắn tối đa 4000 ký tự.");
      mailbox.append(id, "head", b.text.trim());
    }
    return { ok: true };
  }


  // New web clients opt in to a response that can also point to a terminal.
  // Legacy chat-only clients require an ID that works on /chat/sessions.
  const chatPost = m === "POST" && p === "/api/chat/sessions";
  const creatingChat = chatPost && b.kind === undefined;
  const creatingSession = (m === "POST" && p === "/api/sessions") || (chatPost && !creatingChat);
  const kind = creatingSession ? sessionKind(b.kind) : "dialog";
  const opener = creatingChat || creatingSession ? signatureOf(req, b.openedBy) : null;
  // Only direct launches from the board can create this folder. Signed API jobs
  // and all other paths still require an existing directory.
  if (opener && req.headers.origin && b.openedBy == null && b.cwd === path.join(os.homedir(), "projects", "_scratch")) {
    try {
      mkdirSync(b.cwd, { recursive: true });
    } catch {
      throw new HttpError(400, "Không tạo được thư mục nháp ~/projects/_scratch. Kiểm tra quyền ghi của thư mục projects.");
    }
  }
  const historyKey = creatingSession ? b.historyKey : undefined;
  const resume = typeof historyKey === "string" ? historyResume(historyKey) : null;
  if (historyKey !== undefined) {
    if (typeof historyKey !== "string" || b.kind !== "terminal" || b.worktree || b.prompt || b.agent || b.account || b.cwd)
      throw new HttpError(400, "Use kind=terminal and historyKey without launch overrides");
    if (!resume) throw new HttpError(409, "Không tìm thấy bản gốc có thể nối lại trong Lịch sử.");
    Object.assign(b, {agent:resume.agent, account:resume.account, cwd:resume.cwd, run:false});
  }
  const reviewing = opener && isReviewSession(b);
  if (reviewing) b.role = "review";
  const reviewer = reviewing ? await chooseAgent({ ...b, openedBy: opener, kind }) : null;
  try {
    const signed = creatingChat ? { ...b, ...reviewer, openedBy: opener } : b;
    if (creatingChat && mailbox.transferredTo(opener?.sessionId ?? "")) throw new HttpError(409,"Phiên đã bàn giao");
    const judged = creatingChat ? gate(b.role === "head" ? undefined : opener?.sessionId, b, typeof b.cwd === "string" ? b.cwd : "") : null;
    if (judged && !judged.ok) throw new HttpError(judged.status, judged.error);
    const chat = creatingSession ? undefined : await chatRoute(m, p, signed);
    if (creatingChat && judged && chat) {
      const id = (chat as { sessionId: string }).sessionId;
      conductor.watch(judged.head, { sessionId: id, title: typeof b.title === "string" ? b.title : id, cwd: b.cwd as string, agent: (typeof signed.agent === "string" ? signed.agent : "claude") as Agent, taskId: judged.taskId, accept: judged.accept, commands: judged.commands, role: typeof b.role === "string" ? b.role : undefined, gated: true });
    }
    if (chat !== undefined) return chat as Json;
    const history = await historyRoute(m, p, url.searchParams);
    if (history !== undefined) return history as Json;
  } catch (e) {
    if (e instanceof ChatHttpError) throw new HttpError(e.status, e.message);
    throw e;
  }

  if (m === "PATCH" && (hit = /^\/api\/sessions\/([^/]+)$/.exec(p))) {
    const id = requireId(hit[1]);
    if (b.title !== undefined && b.title !== null && typeof b.title !== "string") throw new HttpError(400, "title must be a string");
    if (!renameDialog(id, b.title) && !renameSession(id, b.title)) throw new HttpError(404, "no such session on this host");
    return { ok: true, sessionId: id };
  }
  if (m === "POST" && p === "/api/sessions/sign") {
    const ids = b.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) throw new HttpError(400, "ids must be a list of 1 to 50 session ids");
    const r = signSessions(ids.map((id) => requireId(String(id))), readSignature(b.openedBy), Boolean(req.headers.origin), chatSignatures);
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { ok: true, sessionIds: ids };
  }
  if (creatingSession && opener) {
    const openedBy = opener;
    const chosen = reviewer ?? await chooseAgent({ ...b, kind });
    const agent = chosen.agent;
    if (b.cwd !== undefined && typeof b.cwd !== "string") throw new HttpError(400, "cwd must be a string");
    const rawCwd = typeof b.cwd === "string" && b.cwd.trim() ? b.cwd.trim() : os.homedir() || "/";
    const cwd = existingDir(rawCwd);
    if (!cwd) throw new HttpError(400, "cwd is not an existing directory");
    if (b.prompt !== undefined && typeof b.prompt !== "string") throw new HttpError(400, "prompt must be a string");
    const prompt = (b.prompt as string | undefined) ?? "";
    if (prompt.length > PROMPT_MAX) throw new HttpError(413, `prompt exceeds ${PROMPT_MAX} characters`);
    let mcp: string[] | null = null;
    if (b.mcp !== undefined && b.mcp !== null) {
      if (!Array.isArray(b.mcp) || b.mcp.some((x) => typeof x !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(x))) throw new HttpError(400, "mcp must be a list of server names");
      mcp = b.mcp as string[];
    }
    const account = chosen.account;
    const worktree = readWorktree(b.worktree);
    // Codex may not work without a reading, so one is fetched before it is judged.
    if (agent === "codex" && !chosen.autoPick) await probeCodexLogins();
    if (agent === "antigravity" && !chosen.autoPick) await probeAgyLogins();
    let model: string | null = null;
    if (b.model !== undefined && b.model !== null && b.model !== "") {
      if (typeof b.model !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(b.model)) throw new HttpError(400, "model must be a model id");
      model = b.model;
    }
    let effort: Effort | null = null;
    if (b.effort !== undefined && b.effort !== null && b.effort !== "") {
      if (!isEffort(b.effort)) throw new HttpError(400, "effort must be one of low, medium, high, xhigh, max");
      if (agent !== "antigravity") effort = b.effort;
    }
    // A new worktree is not there yet: evidence is judged against the folder it will get.
    const workCwd = worktree ? plannedWorktreeCwd(cwd, worktree.task, worktree.base) : cwd;
    if (openedBy.sessionId && mailbox.transferredTo(openedBy.sessionId)) throw new HttpError(409,"Phiên đã bàn giao");
    const judged = gate(b.role === "head" ? undefined : openedBy.sessionId, b, cwd, workCwd !== null, workCwd ?? cwd);
    if (judged && !judged.ok) throw new HttpError(judged.status, judged.error);
    if (resume) {
      const dialogId = dialogForNative(agent, resume.dialog.nativeId);
      if (dialogId) throw new HttpError(409, "Hãy mở Terminal từ hộp thoại đang có.", { dialogId });
      const current = historyResume(String(historyKey));
      if (!current || current.agent !== agent || current.dialog.nativeId !== resume.dialog.nativeId || current.cwd !== resume.cwd || current.dialog.home !== resume.dialog.home)
        throw new HttpError(409, "Bản gốc trong Lịch sử đã thay đổi.");
    }
    const r = startNewSession({ agent, cwd, prompt, dialog: resume?.dialog, run: b.run !== false, worktree, mcp, trust: b.trust === true, account, model, effort, title: typeof b.title === "string" ? b.title : resume?.title ?? null, openedBy, role: b.role === "head" || b.role === "review" ? b.role : undefined, autoPick: chosen.autoPick },
      kind, b.mode);
    if (!r.ok) throw new HttpError(r.status, r.error, r.skips ? { blocked: r.skips } : {});
    if (judged) conductor.watch(judged.head, { sessionId: r.sessionId, title: (typeof b.title === "string" && b.title.trim()) || prompt.slice(0, 60) || r.sessionId.slice(0, 8), cwd: r.cwd, agent: r.agent, taskId: judged.taskId, accept: judged.accept, commands: judged.commands, role: typeof b.role === "string" ? b.role : undefined, gated: true });
    return {
      ok: true,
      kind: r.kind,
      fallbackReason: r.fallbackReason,
      ...(judged ? { judged: judged.accept } : {}),
      sessionId: r.sessionId,
      level: r.level,
      agent: r.agent,
      accountId: r.accountId,
      ...(chosen.autoPick ? { autoPick: chosen.autoPick as unknown as Json } : {}),
      ...(r.skipped.length ? { skippedAccounts: r.skipped, skips: r.skips } : {}),
      cwd: r.cwd,
      worktree: r.worktree,
      trusted: r.trusted,
      seedRuns: b.run !== false && prompt.trim() !== "",
    };
  }
  if (m === "POST" && p === "/api/jobs") {
    const chosen = await chooseAgent(b);
    const agent = chosen.agent;
    const cwd = typeof b.cwd === "string" ? existingDir(b.cwd) : null;
    if (!cwd) throw new HttpError(400, "cwd (existing directory) is required");
    if (typeof b.prompt !== "string" || !b.prompt.trim()) throw new HttpError(400, "prompt is required");
    if (b.prompt.length > PROMPT_MAX) throw new HttpError(413, `prompt exceeds ${PROMPT_MAX} characters`);
    const account = chosen.account;
    if (agent === "codex" && !chosen.autoPick) await probeCodexLogins();
    if (agent === "antigravity" && !chosen.autoPick) await probeAgyLogins();
    const picked = pickLogin(agent, account);
    if (!picked.ok) throw new HttpError(picked.status, picked.error, picked.skips ? { blocked: picked.skips } : {});
    const r = startJob(agent, cwd, b.prompt, picked.login);
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { ok: true, jobId: r.job.id, agent, accountId: picked.login.accountId, cwd, ...(chosen.autoPick ? { autoPick: chosen.autoPick as unknown as Json } : {}) };
  }
  // Light jobs on the Mac over ssh (see src/macJobs.ts). The agent's own login, same quota check as /api/jobs.
  if (m === "POST" && p === "/api/mac/jobs") {
    const chosen = await chooseAgent(b, MAC_AGENTS, "default");
    const agent = chosen.agent;
    if (typeof b.cwd !== "string" || !path.isAbsolute(b.cwd)) throw new HttpError(400, "cwd (absolute WSL repo path) is required");
    if (typeof b.prompt !== "string" || !b.prompt.trim()) throw new HttpError(400, "prompt is required");
    if (b.prompt.length > PROMPT_MAX) throw new HttpError(413, `prompt exceeds ${PROMPT_MAX} characters`);
    const kind = b.kind === undefined ? "read" : b.kind;
    if (kind !== "read" && kind !== "edit") throw new HttpError(400, "kind must be read or edit");
    const picked = pickLogin(agent, "default", undefined, undefined, readAccount(b.account) === "default");
    if (!picked.ok) throw new HttpError(picked.status, picked.error, picked.skips ? { blocked: picked.skips } : {});
    const r = startMacJob({ agent, cwd: b.cwd, prompt: b.prompt, kind, branch: typeof b.branch === "string" ? b.branch : null });
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { ok: true, jobId: r.job.id, agent, kind, macDir: r.job.macDir, branch: r.job.branch, ...(chosen.autoPick ? { autoPick: chosen.autoPick as unknown as Json } : {}) };
  }
  if (m === "GET" && p === "/api/mac/jobs") return { jobs: recentMacJobs(Math.min(Number(url.searchParams.get("limit")) || 20, 200)) as unknown as Json };
  if (m === "GET" && (hit = /^\/api\/mac\/jobs\/([^/]+)$/.exec(p))) {
    const job = macJobState(requireId(hit[1]));
    if (!job) throw new HttpError(404, "no such Mac job");
    return job as unknown as Json;
  }
  if (m === "GET" && p === "/api/jobs") return { jobs: recentJobs(Math.min(Number(url.searchParams.get("limit")) || 20, 200)) };
  if (m === "GET" && (hit = /^\/api\/jobs\/([^/]+)$/.exec(p))) {
    const job = getJob(requireId(hit[1]));
    if (!job) throw new HttpError(404, "no such job");
    return job as unknown as Json;
  }
  if (m === "POST" && (hit = /^\/api\/conductor\/([^/]+)\/decision$/.exec(p))) {
    // only the board (a browser sends Origin) accepts work: a head must not accept its own
    if (!req.headers.origin) throw new HttpError(403, "chỉ Huy nhận hoặc trả báo cáo, trên bảng Baton");
    if (b.action === "skip" && b.accept === undefined) {
      const result = conductor.skip(requireId(hit[1]));
      if (!result.ok) throw new HttpError(result.status, result.error);
      return { ok: true };
    }
    if (b.action !== undefined) throw new HttpError(400, "Quyết định không hợp lệ");
    if (typeof b.accept !== "boolean") throw new HttpError(400, "accept must be true or false");
    const r = await conductor.decide(requireId(hit[1]), { accept: b.accept, note: typeof b.note === "string" ? b.note : undefined });
    if (!r.ok) throw new HttpError(r.status, r.error);
    return { ok: true };
  }
  if (m === "POST" && (hit = /^\/api\/plans\/([^/]+)\/answers$/.exec(p))) {
    const id = requireId(hit[1]);
    if (b.mailbox && !req.headers.origin) throw new HttpError(403, "Chỉ gửi câu trả lời từ bảng Baton");
    const r = answerPlan(id, b.answers);
    if (!r.ok) throw new HttpError(r.status, r.error);
    if (b.mailbox) {
      const answers = b.answers as Record<string, string>;
      const lines = r.plan.decisions.filter(d => Object.hasOwn(answers, d.id)).map(d =>
        d.question + " - " + (d.answer === "theo gợi ý" && d.suggest ? d.suggest : d.answer));
      mailbox.append(id, "huy", lines.join("\n"));
    }
    return { ok: true, plan: r.plan as unknown as Json };
  }
  if (m === "DELETE" && (hit = /^\/api\/plans\/([^/]+)$/.exec(p))) {
    if (!retirePlan(decodeURIComponent(hit[1]))) throw new HttpError(404, "no such plan");
    return { ok: true };
  }
  if (m === "PUT" && (hit = /^\/api\/plans\/([^/]+)$/.exec(p))) {
    const id = requireId(hit[1]);
    const parsed = parsePlan(b);
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    const written = writePlan(id, parsed.plan);
    if (!written.ok) throw new HttpError(413, written.error);
    return { ok: true, id };
  }
  if (m === "PUT" && p === "/api/sessions/order") {
    if (!Array.isArray(b.order) || b.order.length > 100 || b.order.some((x) => typeof x !== "string" || !ID_RE.test(x.replace(/^chat:/, "")))) {
      throw new HttpError(400, "order must be a list of session ids");
    }
    const order = writeSessionOrder(b.order as string[]);
    return { ok: true, order };
  }
  // Its own path, so a core that predates it answers 404 instead of closing sessions on the board.
  if (m === "POST" && p === "/api/sessions/archived/close") {
    const ids = closeStaleArchived(0);
    return { ok: true, count: ids.length, ids };
  }
  if (m === "POST" && p === "/api/sessions/cleanup") {
    const action = b.action === undefined ? "archive" : b.action;
    if (action !== "archive" && action !== "close") throw new HttpError(400, "action must be archive or close");
    let minIdleSeconds = 0;
    if (b.minIdleSeconds !== undefined && b.minIdleSeconds !== null) {
      if (typeof b.minIdleSeconds !== "number" || !Number.isFinite(b.minIdleSeconds) || b.minIdleSeconds < 0) {
        throw new HttpError(400, "minIdleSeconds must be a non-negative number");
      }
      minIdleSeconds = b.minIdleSeconds;
    }
    return { ok: true, ...cleanupIdleSessions({ action, minIdleSeconds }) };
  }
  if (m === "POST" && (hit = /^\/api\/sessions\/([^/]+)\/archive$/.exec(p))) {
    const id = requireId(hit[1]);
    const r = archiveSession(id);
    if (!r.ok) throw new HttpError(404, "no such session on this host");
    return { ok: true, sessionId: id, archived: true, archivedAt_ms: r.archivedAt_ms };
  }
  if (m === "POST" && (hit = /^\/api\/sessions\/([^/]+)\/unarchive$/.exec(p))) {
    const id = requireId(hit[1]);
    if (!unarchiveSession(id)) throw new HttpError(404, "no such session on this host");
    return { ok: true, sessionId: id, archived: false };
  }
  if (m === "DELETE" && (hit = /^\/api\/sessions\/([^/]+)$/.exec(p))) {
    const id = requireId(hit[1]);
    if (["1", "true"].includes(url.searchParams.get("unlessChecking") ?? "")) {
      // Looked up and closed in one step, so a check that starts in between cannot lose its session.
      const item = conductor.list().map(board => board.items[id]).find(i => i?.status === "checking");
      if (item) throw new HttpError(409, item.checkingSince_ms == null ? "Baton còn giữ phiên trong hàng kiểm" : "Baton đang kiểm phiên này");
    }
    const chat = readChatMeta(id);
    if (chat) {
      if (!chat.closed) chatRoute("DELETE", "/api/chat/sessions/"+id, {});
      return {ok:true, sessionId:id, closed:!chat.closed};
    }
    const closed = closeSession(id, req.headers.origin ? "Huy" : "api");
    const dialogId = readMeta()[id]?.dialog?.id;
    if (closed && dialogId) linkedTerminal(dialogId);
    return { ok: true, sessionId: id, closed };
  }
  if (m === "POST" && (hit = /^\/api\/terminal\/([^/]+)\/reply$/.exec(p))) {
    const id = requireId(hit[1]);
    const chat = readChatMeta(id);
    if (chat && !chat.closed) {
      if (typeof b.key === "string" && ["esc","escape","ctrl+c"].includes(b.key.toLowerCase()))
        return chatRoute("POST", "/api/chat/sessions/"+id+"/interrupt", {}) as Json;
      if (typeof b.text !== "string" || b.key || b.keys || b.submit === false || b.text.length > REPLY_MAX)
        throw new HttpError(400,"Use dialog messages or permission requests");
      if (b.messageOnly && !req.headers.origin) throw new HttpError(403,"Chỉ gửi tin từ bảng Baton.");
      await sendSessionLine(id, withImages(b).text);
      return {ok:true};
    }
    if (!tmux.hasSession(id)) throw new HttpError(404, "no such session on this host");
    if (choosing.has(id)) throw new HttpError(409, "Phiên đang nhận lựa chọn.");
    if ("expectedChoice" in b || "optionIndex" in b) {
      choosing.add(id);
      try {
        const sent = await replyToChoice(b, {
          screen: () => tmux.capture(id, { maxAgeMs: 0 }),
          send: bytes => tmux.sendLiteral(id, bytes),
          wait: () => new Promise(done => setTimeout(done, 80)),
        });
        if (!sent) throw new HttpError(409, "Hộp lựa chọn đã đổi hoặc chưa đọc được.");
        return { ok: true };
      } finally {
        choosing.delete(id);
      }
    }
    if (b.messageOnly === true) {
      if (!req.headers.origin) throw new HttpError(403, "Chỉ gửi tin từ bảng Baton.");
      if (typeof b.text !== "string" || b.text.length > REPLY_MAX) throw new HttpError(400, "Tin nhắn tối đa 4000 ký tự.");
      await sendSessionLine(id, withImages(b).text, true);
      return { ok: true };
    }
    const keys = typeof b.key === "string" ? [b.key] : Array.isArray(b.keys) ? b.keys : null;
    if (keys) {
      if (keys.length === 0 || keys.length > 16) throw new HttpError(400, "1-16 keys");
      const bytes = keys.map((k) => (typeof k === "string" ? KEY_BYTES[k.toLowerCase()] : undefined));
      if (bytes.some((x) => x === undefined)) throw new HttpError(400, "unknown key");
      if (bytes.includes("\r")) {
        const screen = tmux.capture(id, { maxAgeMs: 0 });
        if (screen && !classifyScreen(screen).interactiveMenu) terminalTurn(id);
      }
      for (const x of bytes) if (!tmux.sendLiteral(id, x as string)) throw new HttpError(409, `session ${id} has no terminal`);
      return { ok: true };
    }
    if (b.submit !== undefined && typeof b.submit !== "boolean") throw new HttpError(400, "submit must be a boolean");
    if (b.raw !== undefined && typeof b.raw !== "boolean") throw new HttpError(400, "raw must be a boolean");
    const submit = b.submit !== false;
    if (typeof b.text !== "string" || (submit ? !b.text.trim() : b.text.length === 0)) throw new HttpError(400, "text or key is required");
    if (b.text.length > REPLY_MAX) throw new HttpError(413, `reply exceeds ${REPLY_MAX} characters`);
    if (pendingMessages.has(id)) throw new HttpError(409, "Đang gửi tin khác tới phiên.");
    pendingMessages.add(id);
    try { await typeLine(id, b.text, { submit, ...(typeof b.raw === "boolean" ? { raw: b.raw } : {}) }); }
    finally { pendingMessages.delete(id); }
    return { ok: true };
  }
  if (m === "GET" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)\/busy$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    return busyWith(agent, id);
  }
  if (m === "POST" && p === "/api/accounts") {
    if (!isAgent(b.agent)) throw new HttpError(400, "agent is required");
    const added = addAccount({ agent: b.agent, label: b.label, quotaLimited: b.quotaLimited, threshold: b.threshold });
    return { ok: true, ...added };
  }
  if (m === "PUT" && p === "/api/accounts/order") {
    if (!isAgent(b.agent)) throw new HttpError(400, "agent is required");
    return { ok: true, agent: b.agent, order: reorderAccounts(b.agent, b.order) };
  }
  if (m === "POST" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)\/login$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    return { ok: true, ...openLogin(agent, id, { deviceAuth: b.deviceAuth === true }) };
  }
  if (m === "POST" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)\/logout$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    await logoutAccount(agent, id);
    return { ok: true };
  }
  if (m === "POST" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)\/check$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    return { ok: true, ...(await checkAccount(agent, id)) } as unknown as Json;
  }
  if (m === "PATCH" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    patchAccount(agent, id, { label: b.label, quotaLimited: b.quotaLimited });
    return { ok: true };
  }
  if (m === "DELETE" && (hit = /^\/api\/accounts\/([^/]+)\/([^/]+)$/.exec(p))) {
    const { agent, id } = accountPath(hit[1], hit[2]);
    return { ok: true, ...(await removeAccount(agent, id, b.confirmHome)) };
  }
  if (m === "PUT" && p === "/api/baton/usage") {
    const pct = b.percent === null ? null : typeof b.percent === "number" && Number.isFinite(b.percent) && b.percent >= 0 && b.percent <= 100 ? b.percent : undefined;
    if (!isAgent(b.agent) || pct === undefined) throw new HttpError(400, "agent and percent (0-100 or null) are required");
    const login = settingLogin(b.agent, b.account);
    writePatch({ [login.key]: { manualPercent: pct } });
    return loginStatus(login);
  }
  if (m === "PUT" && p === "/api/baton/policy") {
    if (b.autoArchiveIdleMinutes !== undefined) {
      const v = b.autoArchiveIdleMinutes;
      if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 1440)) {
        throw new HttpError(400, "autoArchiveIdleMinutes must be 1-1440 or null");
      }
      updatePolicy((raw) => {
        if (v === null) delete raw.autoArchiveIdleMinutes;
        else raw.autoArchiveIdleMinutes = Math.floor(v);
      });
      if (b.allStandby === undefined && b.agent === undefined) return statusPayload();
    }
    if (b.allStandby !== undefined) {
      if (typeof b.allStandby !== "boolean") throw new HttpError(400, "allStandby must be a boolean");
      const keys = AGENTS.flatMap((a) => loadPolicy().logins[a].map((l) => l.key));
      writePatch(Object.fromEntries(keys.map((k) => [k, { standby: b.allStandby as boolean }])));
      return statusPayload();
    }
    if (!isAgent(b.agent)) throw new HttpError(400, "agent is required");
    const patch: Patch = {};
    if (b.standby !== undefined) {
      if (typeof b.standby !== "boolean") throw new HttpError(400, "standby must be a boolean");
      patch.standby = b.standby;
    }
    if (b.threshold !== undefined) {
      if (typeof b.threshold !== "number" || !Number.isFinite(b.threshold) || b.threshold < 0 || b.threshold > 100) throw new HttpError(400, "threshold must be 0-100");
      patch.threshold = b.threshold;
    }
    if (b.manualPercent !== undefined) {
      if (b.manualPercent !== null && (typeof b.manualPercent !== "number" || !Number.isFinite(b.manualPercent) || b.manualPercent < 0 || b.manualPercent > 100)) {
        throw new HttpError(400, "manualPercent must be 0-100 or null");
      }
      patch.manualPercent = b.manualPercent as number | null;
    }
    if (Object.keys(patch).length === 0) throw new HttpError(400, "standby, threshold, or manualPercent is required");
    const login = settingLogin(b.agent, b.account);
    writePatch({ [login.key]: patch });
    return loginStatus(login);
  }
  if (m === "POST" && p === "/api/cockpit/spec/append") {
    const cwd = typeof b.cwd === "string" ? existingDir(b.cwd) : null;
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!cwd || !text) throw new HttpError(400, "cwd (existing directory) and text are required");
    if (text.length > PROMPT_MAX) throw new HttpError(413, "text too long");
    const file = path.join(cwd, "SPEC.md");
    const hasContent = existsSync(file) && statSync(file).size > 0;
    const lead = hasContent ? (readFileSync(file, "utf8").endsWith("\n") ? "\n" : "\n\n") : "";
    mkdirSync(cwd, { recursive: true });
    appendFileSync(file, `${lead}${text}\n`);
    return { ok: true, path: file };
  }
  throw new HttpError(404, "not found");
}

function handleTerminalStream(req: http.IncomingMessage, res: http.ServerResponse, id: string, url: URL): void {
  if (!tmux.hasSession(id)) {
    res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "no such session on this host" }));
    return;
  }
  const ansi = url.searchParams.get("ansi") !== "0";
  const rawHist = Number(url.searchParams.get("history"));
  const history = Number.isFinite(rawHist) && rawHist > 0 ? Math.min(Math.floor(rawHist), 5000) : 0;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  let lastScreen: string | null = null;
  const stream = tmux.watchScreen(id, ansi, history, screen => {
    const visible = tmux.withNotice(id, screen);
    if (visible === lastScreen) return;
    lastScreen = visible;
    const st = classifyScreen(screen);
    const prompt = st.attention === "approval" ? parseChoiceBox(screen) : null;
    const payload = { screen: visible, state: stateOf(st), attention: st.attention, interactiveMenu: st.interactiveMenu, prompt, activity: parseActivity(screen, st) };
    if (!res.write(`event: screen\ndata: ${JSON.stringify(payload)}\n\n`)) {
      stream.pause();
      res.once("drain", stream.resume);
    }
  }, () => {
    if (!tmux.hasSession(id)) res.write("event: closed\ndata: {}\n\n");
    res.end(); // a dropped control connection with a live pane can reconnect
  });
  const pingTimer = setInterval(() => {
    if (!res.writableNeedDrain) res.write(": ping\n\n");
  }, 15_000);
  res.once("close", () => {
    clearInterval(pingTimer);
    stream.stop();
  });
}

const pendingMessages = new Set<string>();
function checkMessageTarget(id: string) {
  const target = tmux.listSessions().find(row => row.id === id && !row.dead);
  if (!target || !isAgent(target.agent)) throw new HttpError(409, "Chỉ gửi tin nhắn tới phiên agent.");
  const screen = tmux.capture(id);
  if (screen === null) throw new HttpError(409, "Phiên đã đóng.");
  const status = classifyScreen(screen);
  if (status.attention === "approval" || status.interactiveMenu)
    throw new HttpError(409, "Phiên đang chờ lựa chọn. Mở chi tiết phiên để trả lời.");
}
async function sendSessionLine(id: string, text: string, messageOnly = false): Promise<void> {
  if (chatScreen(id) !== null) {
    try { sendChatLine(id, text); }
    catch (e) {
      if (e instanceof ChatHttpError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }
  else if (messageOnly) {
    if (pendingMessages.has(id)) throw new HttpError(409, "Đang gửi tin khác tới phiên.");
    const content = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ").trim();
    if (!content) throw new HttpError(400, "Tin nhắn trống.");
    pendingMessages.add(id);
    try {
      checkMessageTarget(id);
      if (switchedLogin(id, "Huy nhắn: " + content)) return;
      // The fixed prefix keeps CLI shortcuts out of command position, including shell-mode prefixes.
      if (!tmux.sendLiteral(id, "\x1b[200~Huy nhắn: " + content + "\x1b[201~")) throw new HttpError(409, "Không gửi được tin tới phiên.");
      await new Promise(r => setTimeout(r, 150));
      terminalTurn(id);
      if (!tmux.sendLiteral(id, "\r")) throw new HttpError(409, "Phiên đã đóng trước khi gửi.");
    } finally {
      pendingMessages.delete(id);
    }
  } else await typeLine(id, text);
}
export const newConductor = (): Conductor => hostConductor(sendSessionLine);

export function createServer(opts: { promptingPort?: number; loginDelayMs?: number; conductor?: Conductor; phone?: ReturnType<typeof createPhone> } = {}): http.Server {
  const promptingPort = opts.promptingPort ?? Number(process.env.BATON_PROMPTING_PORT ?? 3000);
  const mailbox = new Mailbox();
  recoverHandoff(mailbox);
  const conductor = opts.conductor ?? newConductor();
  const limiter = new Limiter();
  const server = http.createServer((req, res) => {
    const send = (status: number, payload: unknown, headers: Record<string, string> = {}): void => {
      sendJson(req, res, status, JSON.stringify(payload), { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
    };
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://core.local");
    } catch {
      return send(400, { error: "invalid url" });
    }
    if (!hostAllowed(req.headers.host)) return send(403, { error: "host not allowed" });
    // Reject dot segments before a mockup request can normalize to a different Baton API.
    if (req.url?.startsWith("/api/mockups/") && !url.pathname.startsWith("/api/mockups/")) {
      return send(400, { error: "Invalid mockup path" });
    }
    // Everything outside /api/ is the built GUI (web/dist): one process, one port. The page itself needs
    // no login (it shows the sign-in form); every /api call below still does.
    if (!url.pathname.startsWith("/api/")) {
      serveStatic(req, res, url.pathname).then(
        (handled) => handled || send(405, { error: "method not allowed" }, { allow: "GET, HEAD" }),
        (err: unknown) => send(500, { error: err instanceof Error ? err.message : String(err) }),
      );
      return;
    }
    // PUB snapshot: only straight from this machine. Through a proxy (tailscale serve) it is hidden, as the
    // old web/ front (vite) used to do with a 404.
    if (url.pathname === "/api/pub" || url.pathname.startsWith("/api/pub/")) {
      if (isRemote(req)) return send(404, { error: "not found" });
    }
    const origin = req.headers.origin;
    if (!writeAllowed(req.method ?? "GET", origin, req.headers.host, req.headers["sec-fetch-site"] as string | undefined)) {
      return send(403, { error: "cross-origin write blocked" });
    }
    if (url.pathname.startsWith("/api/auth/")) {
      authRoute(req, url.pathname, () => readBody(req), limiter, { loginDelayMs: opts.loginDelayMs }).then(
        (r) => (r ? send(r.status, r.body, r.headers) : send(404, { error: "not found" })),
        (err: unknown) => (err instanceof HttpError ? send(err.status, { error: err.message }) : send(500, { error: err instanceof Error ? err.message : String(err) })),
      );
      return;
    }
    if (!OPEN_PATHS.has(url.pathname) && !authorized(req)) return send(401, { error: "login required" });
    if (url.pathname === "/api/mockups" || url.pathname.startsWith("/api/mockups/")) {
      // Apply the board's origin check to reads too. Never let a proxied call
      // be reclassified as a local approver by Prompting.
      const site = req.headers["sec-fetch-site"]?.toString().toLowerCase();
      const forwarded = req.headers["x-forwarded-host"]?.toString().toLowerCase();
      if (!writeAllowed("POST", origin, req.headers.host, site) || site === "same-site"
        || (forwarded !== undefined && forwarded !== req.headers.host?.toLowerCase())
        || (req.method !== "GET" && !origin) || (isRemote(req) && hostAllowed(req.headers.host, ""))) {
        return send(403, { error: "Chặn truy cập mockup từ trang khác.", code: "origin_blocked" });
      }
      const deliver = isRemote(req) && origin
        ? (id: string, text: string) => sendBoardMail(req, mailbox, id, { text }, true)
        : undefined;
      void mockups(req, res, promptingPort, () => readBody(req), send, deliver).catch((err: unknown) => {
        if (err instanceof HttpError || err instanceof ChatHttpError) return send(err.status, { error: err.message });
        send(503, { error: "Không kết nối được với Prompting." });
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      return boardStream(res, () => {
        activeRows(Date.now(), { autoArchiveIdleMinutes: loadPolicy().autoArchiveIdleMinutes });
        void probeAllLogins();
        return statusPayload();
      });
    }
    const streamHit = (req.method ?? "GET") === "GET" ? /^\/api\/terminal\/([^/]+)\/stream$/.exec(url.pathname) : null;
    if (streamHit) {
      try {
        handleTerminalStream(req, res, requireId(streamHit[1]), url);
      } catch (err: unknown) {
        if (err instanceof HttpError) return send(err.status, { ...err.extra, error: err.message });
        send(500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    const chatSse = (req.method ?? "GET") === "GET" ? /^\/api\/chat\/sessions\/([^/]+)\/events$/.exec(url.pathname) : null;
    if (chatSse) {
      try {
        chatStream(req, res, chatSse[1], streamSince(url.searchParams.get("since"), req.headers["last-event-id"]));
      } catch (err: unknown) {
        if (err instanceof ChatHttpError) return send(err.status, { error: err.message });
        send(500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (url.pathname === "/api/uploads" || url.pathname.startsWith("/api/uploads/")) {
      void uploadRoute(req, res, url.pathname).then((handled) => handled || send(404, { error: "not found" }));
      return;
    }
    route(req, url, conductor, mailbox).then(
      (payload) => send(200, payload),
      (err: unknown) => {
        if (err instanceof HttpError || err instanceof ChatHttpError || err instanceof AccountError || err instanceof HandoffError || err instanceof ChangesError) return send(err.status, { ...("extra" in err ? err.extra : {}), error: err.message });
        if (err instanceof PolicyFileUnreadable) return send(409, { error: err.message });
        send(500, { error: err instanceof Error ? err.message : String(err) });
      },
    );
  });
  const watch = setInterval(() => {
    try {
      checkChatStalls(loadPolicy().stallMs);
      const snapshot = watchQuota(mailbox, conductor);
      void opts.phone?.scan({ ...snapshot, mailbox, boards: conductor.list() }).catch(() => console.error("ntfy scan failed"));
    }
    catch (error) { console.error("quota watch failed",error); }
  },10000).unref();
  server.on("close", () => { clearInterval(watch); mailbox.close(); });
  return server;
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  const port = Number(process.env.PORT ?? 6856);
  const host = process.env.HOST ?? "127.0.0.1";
  setTimeout(startHistory, 5_000).unref();
  const phone = createPhone();
  const conductor = hostConductor(sendSessionLine, phone.onReport);
  setInterval(() => void conductor.tick().catch((e) => console.error("conductor tick failed", e)), 10_000).unref();
  createServer({ conductor, phone }).listen(port, host, () => console.log(`baton-core on http://${host}:${port} (tmux -L ${tmux.SOCKET}, ${Object.keys(readCache()).length} quota readings)`));
  const sweep = () => {
    try {
      const closed = closeStaleArchived(loadPolicy().autoCloseArchivedHours);
      if (closed.length) console.log(`auto-closed ${closed.length} archived idle session(s): ${closed.join(", ")}`);
    } catch (e) {
      console.error("auto-close sweep failed", e);
    }
  };
  setTimeout(sweep, 60_000).unref();
  setInterval(() => void sweepReports().catch(e => console.error("session report sweep failed", e)), 60 * 60_000).unref();
  setInterval(sweep, 10 * 60_000).unref();
}
