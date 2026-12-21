import type { TurnSettings } from "../../../shared/dialogOptions";
import { parseReplyChoice } from "../../../core/src/prompt.ts";
import { dialogDecision, sendChoice, sendScreenChoice, type ChoiceBox, type ChoiceReply } from "./choice.ts";
import { sessionId as rawSessionId, type OpenedBy } from "./opener.ts";
import { withBackground } from "./chatModel.ts";
import { normalizeAgentId, type AgentId, type DisplayAgentId, type LastReading, type Session, type SessionStatus } from "../fixtures/data.ts";
import type { PlanRow } from "./sessionGroups.ts";
import { linesFromScreen, terminalOptions } from "./screenLines.ts";

// Strip ANSI escape sequences from raw terminal screen captures.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "").replace(/\r/g, "");
}

export interface RateLimitWindow {
  usedPercentage: number;
  resetsAt_sec?: number;
}

export interface RateLimitsResponse {
  claude: { fiveHour?: RateLimitWindow; sevenDay?: RateLimitWindow } | null;
  codex: { fiveHour?: RateLimitWindow; sevenDay?: RateLimitWindow } | null;
  probing?: boolean;
  claudeProbe?: string;
}

export type BlockCode =
  | "standby"
  | "past-expiry"
  | "no-reading"
  | "over-threshold"
  | "over-threshold-stale"
  | "no-folder"
  | "logged-out";

/** Why a login is passed over (core: structured `blocked` / `skips`). */
export interface AccountSkip {
  accountId: string | null;
  key: string;
  code: BlockCode;
  reason: string;
  window?: "fiveHour" | "sevenDay" | null;
  percent?: number;
  threshold?: number;
  resetsAt_sec?: number | null;
}

export interface BatonStatusAgent {
  resetAt?: string | null;
  resetSource?: import("./weeklyReset").ResetSource | null;
  agent: AgentId;
  accountId?: string | null;
  key?: string;
  label?: string;
  home?: string;
  quotaLimited?: boolean;
  loginState?: "ok" | "expired" | "unknown";
  canLogout?: boolean;
  activeSessions?: number;
  loginPane?: string | null;
  fiveHourResetsAt_sec?: number | null;
  sevenDayResetsAt_sec?: number | null;
  blockCode?: BlockCode | null;
  usedPercent: number | null;
  source: "measured" | "manual" | "none";
  verdict: { ok: boolean; reason?: string; code?: BlockCode; window?: "fiveHour" | "sevenDay" | null; percent?: number; threshold?: number; resetsAt_sec?: number | null };
  standby?: boolean;
  threshold?: number;
  expires?: string | null;
  fiveHour?: number | null;
  sevenDay?: number | null;
  lastReading?: LastReading | null;
  manualPercent?: number | null;
}

export interface PendingAccountRow {
  agent: AgentId;
  accountId: string;
  key: string;
  label: string;
  home: string;
  quotaLimited: boolean;
  loginState: "pending";
  loginPane: string | null;
}

export interface BatonStatusResponse {
  order: AgentId[];
  /** the order a new head (đầu não) tries agents in, from the policy file */
  headOrder?: AgentId[];
  agents: BatonStatusAgent[];
  pendingAccounts?: PendingAccountRow[];
  configErrors?: string[];
  autoArchiveIdleMinutes?: number | null;
}

interface TmuxSessionRow {
  key: string;
  cwd: string | null;
  agent: string | null;
  idleSeconds: number;
  attached: boolean;
}

interface UnplacedRow {
  id: string;
  agent: string;
  cwd: string | null;
}

interface GridLayoutCell {
  session?: string | null;
  cwd?: string | null;
  agent?: string | null;
}

interface ActiveSessionRow {
  kind?: "terminal" | "dialog";
  fallbackReason?: string;
  id: string;
  openedBy?: OpenedBy | null;
  handedOffTo?: string;
  originalOpenedBy?: OpenedBy | null;
  role?: "head";
  level?: number | null;
  agent: string | null;
  accountId?: string | null;
  cwd: string | null;
  title?: string;
  state?: "working" | "waiting" | "idle";
  status?: string;
  idleSeconds?: number | null;
  createdAt_ms?: number | null;
  activityAt_ms?: number | null;
  pinIndex?: number | null;
  live?: boolean;
  attention?: "approval" | "quota" | "error" | null;
  quotaResetsAt_sec?: number | null;
  interactiveMenu?: boolean;
  archived?: boolean;
  archivedAt_ms?: number | null;
  tail?: string[];
  /** What the screen says the agent is doing; "background" carries the number of commands. */
  activity?: { kind: string; background: number } | null;
  /** Set by core when the agent's terminal is gone but the session record is kept. */
  ended?: { at_ms: number | null; cause: string; by?: string | null } | null;
}

type ActivityMap = Record<string, { working: boolean; waiting: boolean; event: string | null }>;

/** An error answer from the core; `body` keeps its structured fields (`blocked`, `code`, …). */
export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** A read that has not answered by then is a dead connection (weak phone network), not a slow server. */
export const API_TIMEOUT_MS = 30_000;
/** A message whose reply does not come back by then may or may not have arrived; resending is safe (clientId). */
export const SEND_TIMEOUT_MS = 45_000;

/** `timeoutMs`: reads (GET/HEAD) get API_TIMEOUT_MS by default, writes none (a retried write could act twice). */
export async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  const read = !init?.method || init.method === "GET" || init.method === "HEAD";
  const limit = timeoutMs ?? (read ? API_TIMEOUT_MS : undefined);
  const deadline = new AbortController();
  const own = init?.signal;
  const forward = () => deadline.abort(own?.reason);
  let late = false;
  const timer = limit === undefined ? undefined : setTimeout(() => { late = true; deadline.abort(); }, limit);
  if (own?.aborted) forward();
  else own?.addEventListener("abort", forward, { once: true });
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: "same-origin",
      ...init,
      signal: deadline.signal,
      headers: { Accept: "application/json", ...(init?.headers ?? {}) },
    });
  } catch (e) {
    if (late) throw new Error(`Mạng chậm: máy chủ Baton chưa trả lời sau ${Math.round((limit ?? 0) / 1000)} giây.`);
    throw e;
  } finally {
    clearTimeout(timer);
    own?.removeEventListener("abort", forward);
  }
  const ct = res.headers.get("content-type") ?? "";
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let body: Record<string, unknown> = {};
    if (ct.includes("application/json")) {
      body = ((await res.json().catch(() => null)) as Record<string, unknown> | null) ?? {};
      if (typeof body.error === "string") msg = body.error;
    }
    throw new ApiError(res.status, msg, body);
  }
  if (!ct.includes("application/json")) {
    throw new Error("Phản hồi không phải JSON từ máy chủ Baton");
  }
  return (await res.json()) as T;
}

async function fetchJsonOptional<T>(url: string): Promise<T | null> {
  try {
    return await fetchJson<T>(url);
  } catch {
    return null;
  }
}

export function formatIdle(seconds: number | null | undefined, working: boolean): string {
  if (working) return "đang chạy";
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return "vừa xong";
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} phút`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs} giờ ${rem} phút` : `${hrs} giờ`;
}

export function shortDir(cwd: string | null | undefined): string {
  if (!cwd) return "(chưa rõ thư mục)";
  return cwd.replace(/^\/home\/[^/]+\/projects\//, "").replace(/^\/home\/[^/]+/, "~");
}

const APPROVAL_PROMPT_RE =
  /Enter to confirm|Yes, I trust this folder|Do you want to proceed|Allow once|Allow for this session|\[Y\/n\]|\(y\/n\)|Approve this/i;

function deriveStatus(
  act?: { working: boolean; waiting: boolean; event: string | null },
  fallbackState?: string,
  lines?: string[],
  attention?: "approval" | "quota" | "error" | null,
): SessionStatus {
  if (attention === "approval") return "review";
  if (attention === "quota") return "quota";
  if (attention === "error") return "error";
  if (act?.event === "QuotaReached") return "quota";
  if (act?.event === "StopFailure") return "error";
  if (act?.event === "PermissionRequest" || act?.event === "Notification") {
    return "review";
  }
  if (fallbackState === "working" || act?.working) return "running";
  if (act?.event === "Stop") return "idle";
  if (fallbackState === "waiting" || act?.waiting) {
    const tail = (lines ?? []).slice(-12).join("\n");
    if (APPROVAL_PROMPT_RE.test(tail)) return "review";
    return "idle";
  }
  return "idle";
}



function guessAgentFromScreen(screen: string): DisplayAgentId | null {
  if (/Antigravity CLI|agy/i.test(screen)) return "antigravity";
  if (/Claude Code|anthropic/i.test(screen)) return "claude";
  if (/OpenAI Codex|codex/i.test(screen)) return "codex";
  if (/GitHub Copilot|copilot/i.test(screen)) return "copilot";
  return null;
}

function guessCwdFromScreen(screen: string): string | null {
  const match = screen.match(/(~\/[^\s│─]+|\/home\/[^\s│─]+)/);
  return match ? match[1] : null;
}

export interface LiveSnapshot {
  sessions: Session[];
  archivedCount: number;
  pinnedOrder: string[];
  rateLimits: RateLimitsResponse;
  batonStatus: BatonStatusResponse | null;
  /** null: the plans could not be read, `plansError` says why */
  plans: PlanRow[] | null;
  plansError: string | null;
  fetchedAt: Date;
}

/** An older core has no plans: that is an empty list, not an error. */
export async function fetchPlans(): Promise<Pick<LiveSnapshot, "plans" | "plansError">> {
  try {
    const d = await fetchJson<{ plans: PlanRow[] }>("/api/plans");
    return { plans: d.plans, plansError: null };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { plans: [], plansError: null };
    return { plans: null, plansError: e instanceof Error ? e.message : "không gọi được máy chủ" };
  }
}

export async function fetchQuotaSnapshot() {
  const [rateLimits, batonStatus] = await Promise.all([
    fetchJson<RateLimitsResponse>("/api/rate-limits"),
    getBatonStatus(),
  ]);
  return { rateLimits, batonStatus };
}

export async function fetchSessionSnapshot() {
  const activeData = await fetchJson<{
    sessions: ActiveSessionRow[];
    archivedCount?: number;
    screens?: Record<string, string>;
    order?: string[];
  }>("/api/sessions/active?detail=1&screens=1&kind=terminal");
  // Older cores have no bundled screens or order. Keep their individual reads on fallback.
  const bundled = activeData.screens !== undefined;
  const [tmuxData, unplacedData, gridData, order] = bundled
    ? [null, null, null, activeData.order ?? []] as const
    : await Promise.all([
        fetchJson<{ sessions: TmuxSessionRow[] }>("/api/tmux/sessions"),
        fetchJsonOptional<{ sessions: UnplacedRow[] }>("/api/sessions/unplaced"),
        fetchJsonOptional<{ layout?: { cells?: GridLayoutCell[] } }>("/api/grid-layout"),
        fetchSessionOrder().catch(() => null),
      ]);

  const gridById = new Map<string, GridLayoutCell>();
  for (const c of gridData?.layout?.cells ?? []) {
    if (c.session) gridById.set(c.session, c);
  }

  const merged = new Map<
    string,
    {
      id: string;
      openedBy?: OpenedBy | null;
      handedOffTo?: string;
      originalOpenedBy?: OpenedBy | null;
      role?: "head";
      level?: number | null;
      agent: string | null;
      accountId?: string | null;
      cwd: string | null;
      title?: string;
      state?: string;
      stalled?: boolean;
      attention?: "approval" | "quota" | "error" | null;
      quotaResetsAt_sec?: number | null;
      interactiveMenu?: boolean;
      idleSeconds?: number | null;
      createdAt_ms?: number | null;
      activityAt_ms?: number | null;
      pinIndex?: number | null;
      archived?: boolean;
      archivedAt_ms?: number | null;
      tail?: string[];
      ended?: boolean;
      background?: number;
    }
  >();

  for (const row of activeData?.sessions ?? []) {
    if (row.kind === "dialog") continue; // liveStore merges /chat/sessions separately
    merged.set(row.id, {
      id: row.id,
      tail: row.tail,
      openedBy: row.openedBy,
      role: row.role, level: row.level,
      handedOffTo: row.handedOffTo, originalOpenedBy: row.originalOpenedBy,
      agent: row.agent,
      accountId: row.accountId ?? null,
      cwd: row.cwd,
      title: row.title,
      state: row.state,
      stalled: row.status === "co-the-treo",
      attention: row.attention ?? null,
      quotaResetsAt_sec: row.quotaResetsAt_sec ?? null,
      interactiveMenu: Boolean(row.interactiveMenu),
      idleSeconds: row.idleSeconds,
      createdAt_ms: row.createdAt_ms ?? null,
      activityAt_ms: row.activityAt_ms ?? null,
      pinIndex: typeof row.pinIndex === "number" ? row.pinIndex : null,
      archived: Boolean(row.archived),
      archivedAt_ms: row.archivedAt_ms ?? null,
      ended: Boolean(row.ended) || row.live === false,
      background: row.activity?.kind === "background" ? row.activity.background : 0,
    });
  }

  for (const row of tmuxData?.sessions ?? []) {
    const prev = merged.get(row.key);
    const cell = gridById.get(row.key);
    merged.set(row.key, {
      id: row.key,
      tail: prev?.tail,
      openedBy: prev?.openedBy,
      role: prev?.role, level: prev?.level,
      handedOffTo: prev?.handedOffTo, originalOpenedBy: prev?.originalOpenedBy,
      agent: prev?.agent ?? row.agent ?? cell?.agent ?? null,
      accountId: prev?.accountId ?? null,
      cwd: prev?.cwd ?? row.cwd ?? cell?.cwd ?? null,
      title: prev?.title,
      state: prev?.state,
      stalled: prev?.stalled,
      attention: prev?.attention,
      quotaResetsAt_sec: prev?.quotaResetsAt_sec ?? null,
      interactiveMenu: prev?.interactiveMenu,
      idleSeconds: prev?.idleSeconds ?? row.idleSeconds,
      createdAt_ms: prev?.createdAt_ms ?? null,
      activityAt_ms: prev?.activityAt_ms ?? (typeof row.idleSeconds === "number" ? Date.now() - row.idleSeconds * 1000 : null),
      pinIndex: prev?.pinIndex ?? null,
      archived: prev?.archived ?? false,
      archivedAt_ms: prev?.archivedAt_ms ?? null,
      ended: prev?.ended,
      background: prev?.background,
    });
  }

  for (const row of unplacedData?.sessions ?? []) {
    const prev = merged.get(row.id);
    if (!prev) {
      merged.set(row.id, { id: row.id, agent: row.agent, cwd: row.cwd });
    } else {
      merged.set(row.id, { ...prev, agent: prev.agent ?? row.agent, cwd: prev.cwd ?? row.cwd });
    }
  }

  const ids = [...merged.keys()];
  const activity: ActivityMap =
    !bundled && ids.length > 0 ? (await fetchJsonOptional<ActivityMap>(`/api/activity?ids=${encodeURIComponent(ids.join(","))}`)) ?? {} : {};

  // Bundled rows already carry a tail beyond the screen cap. Limit only legacy per-row requests.
  const sessions: Session[] = await Promise.all(
    (bundled ? ids : ids.slice(0, 16)).map(async (id) => {
      const info = merged.get(id)!;
      const [screenRes, detailRes] = await Promise.all([
        bundled ? { screen: activeData.screens?.[id] } : fetchJsonOptional<{ screen: string }>(`/api/terminal/${encodeURIComponent(id)}/screen?ansi=1`),
        !bundled && info.cwd
          ? fetchJsonOptional<{ memo?: string; aiTitle?: string; agentTitle?: string; lastPrompt?: string }>(
              `/api/session/${encodeURIComponent(id)}?cwd=${encodeURIComponent(info.cwd)}&agent=${encodeURIComponent(info.agent ?? "claude")}`,
            )
          : Promise.resolve(null),
      ]);

      const rawScreen = screenRes?.screen ?? "";
      const cleanScreen = stripAnsi(rawScreen);
      const lines = linesFromScreen(rawScreen || info.tail?.join("\n") || "");
      const act = activity[id];
      const { status, background } = withBackground(info.ended ? "interrupted" : deriveStatus(act, info.state, lines, info.attention), info.background);
      const resolvedAgent: DisplayAgentId = info.agent ? normalizeAgentId(info.agent) : (guessAgentFromScreen(cleanScreen) ?? "shell");
      const rawCwd = info.cwd ?? guessCwdFromScreen(cleanScreen);
      const summary =
        info.title ||
        detailRes?.memo ||
        detailRes?.aiTitle ||
        detailRes?.agentTitle ||
        detailRes?.lastPrompt ||
        lines[lines.length - 1]?.trim() ||
        "Đang mở";

      return {
        uid: id,
        openedBy: info.openedBy,
        role: info.role, level: info.level,
        handedOffTo: info.handedOffTo, originalOpenedBy: info.originalOpenedBy,
        agent: resolvedAgent,
        ...terminalOptions(cleanScreen),
        accountId: info.accountId ?? null,
        dir: shortDir(rawCwd),
        rawCwd,
        status,
        stalled: status === "running" && info.stalled,
        background,
        since: background ? `còn ${background} lệnh nền` : formatIdle(info.idleSeconds, status === "running"),
        summary: summary.slice(0, 100),
        lines: lines.length > 0 ? lines : ["(chưa có nội dung terminal)"],
        screen: cleanScreen,
        ansiScreen: rawScreen,
        createdAt_ms: info.createdAt_ms ?? null,
        activityAt_ms: info.activityAt_ms ?? null,
        pinIndex: info.pinIndex ?? null,
        interactiveMenu: Boolean(info.interactiveMenu),
        quotaResetsAt_sec: info.quotaResetsAt_sec ?? null,
        archived: Boolean(info.archived),
        ended: info.ended,
        archivedAt_ms: info.archivedAt_ms ?? null,
      };
    }),
  );

  const pinnedOrder = sessions
    .filter((s) => typeof s.pinIndex === "number")
    .sort((a, b) => (a.pinIndex as number) - (b.pinIndex as number))
    .map((s) => s.uid);

  return {
    sessions,
    archivedCount: typeof activeData?.archivedCount === "number" ? activeData.archivedCount : 0,
    pinnedOrder,
    order,
    fetchedAt: new Date(),
  };
}

export async function fetchArchivedSessions(): Promise<Session[]> {
  const data = await fetchJsonOptional<{ sessions: ActiveSessionRow[] }>("/api/sessions/active?detail=1&archived=1");
  return (data?.sessions ?? []).map((row) => {
    const resolvedAgent: DisplayAgentId = row.agent ? normalizeAgentId(row.agent) : "shell";
    const lines = row.tail && row.tail.length > 0 ? row.tail : ["(đã lưu trữ)"];
    return {
      uid: row.id,
      openedBy: row.openedBy,
      role: row.role, level: row.level,
      handedOffTo: row.handedOffTo, originalOpenedBy: row.originalOpenedBy,
      agent: resolvedAgent,
      accountId: row.accountId ?? null,
      dir: shortDir(row.cwd),
      rawCwd: row.cwd,
      status: row.ended ? "interrupted" : deriveStatus(undefined, row.state, lines, row.attention),
      since: formatIdle(row.idleSeconds, false),
      summary: (row.title || lines[lines.length - 1] || "Đã xong").slice(0, 100),
      lines,
      createdAt_ms: row.createdAt_ms ?? null,
      activityAt_ms: row.activityAt_ms ?? null,
      pinIndex: null,
      interactiveMenu: false,
      archived: true,
      archivedAt_ms: row.archivedAt_ms ?? null,
    };
  });
}

export async function fetchTerminalScreen(
  sessionId: string,
  opts: { ansi?: boolean; history?: number } = {},
): Promise<string> {
  const params = new URLSearchParams();
  if (opts.ansi !== false) params.set("ansi", "1");
  if (typeof opts.history === "number" && opts.history > 0) {
    params.set("history", String(Math.min(5000, Math.floor(opts.history))));
  }
  const qs = params.toString();
  const data = await fetchJson<{ screen: string }>(
    `/api/terminal/${encodeURIComponent(sessionId)}/screen${qs ? `?${qs}` : ""}`,
  );
  return data.screen ?? "";
}

export interface SessionHandoffDraft {
  sessionId: string;
  agent: string | null;
  accountId: string | null;
  cwd: string;
  title: string;
  prompt: string;
  lastUser: string;
  lastAssistant: string;
  gitStatus: string;
}

export async function fetchSessionHandoff(sessionId: string): Promise<SessionHandoffDraft> {
  return fetchJson<SessionHandoffDraft>(`/api/session/${encodeURIComponent(sessionId)}/handoff`);
}

export interface SessionUsage {
  sessionId: string;
  agent?: string | null;
  input: number;
  output: number;
  thinking: number;
  cache_read: number;
  cache_write: number;
  total: number;
  calls: number;
  source?: string | null;
}

export async function fetchSessionUsage(
  sessionId: string,
  opts?: { cwd?: string | null; agent?: string | null },
): Promise<SessionUsage | null> {
  const params = new URLSearchParams();
  if (opts?.cwd) params.set("cwd", opts.cwd);
  if (opts?.agent) params.set("agent", opts.agent);
  const qs = params.toString();
  return fetchJsonOptional<SessionUsage>(
    `/api/session/${encodeURIComponent(sessionId.replace(/^chat:/, ""))}/usage${qs ? `?${qs}` : ""}`,
  );
}

export async function putManualUsage(
  agent: AgentId,
  percent: number | null,
  accountId: string | null = null,
): Promise<BatonStatusAgent> {
  return fetchJson<BatonStatusAgent>("/api/baton/usage", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent, account: accountId, percent }),
  });
}

export async function putBatonPolicy(patch: {
  agent: AgentId;
  account?: string | null;
  standby?: boolean;
  threshold?: number;
  manualPercent?: number | null;
}): Promise<BatonStatusAgent> {
  return fetchJson<BatonStatusAgent>("/api/baton/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export const getBatonStatus = () => fetchJson<BatonStatusResponse>("/api/baton/status");

export async function putAllStandby(allStandby: boolean): Promise<BatonStatusResponse> {
  return fetchJson<BatonStatusResponse>("/api/baton/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ allStandby }),
  });
}

export async function putAutoArchiveMinutes(autoArchiveIdleMinutes: number | null): Promise<BatonStatusResponse> {
  return fetchJson<BatonStatusResponse>("/api/baton/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ autoArchiveIdleMinutes }),
  });
}

const choiceDeps = (id: string) => ({
  readBox: async () => parseReplyChoice(await fetchTerminalScreen(id, { ansi: false })),
  send: (body: ChoiceReply) => sendTerminalReply(id, body),
});

export async function sendSessionChoice(id: string, box: ChoiceBox, index: number, text?: string) {
  return sendChoice(choiceDeps(id), box, index, text);
}

// Use the exact snapshot that supplied the button, including its displayed label.
export async function sendScreenOption(id: string, raw: string, index?: number, label?: string, confirm = false) {
  if (id.startsWith("chat:")) {
    const decision = dialogDecision(raw, confirm);
    if (!decision || index !== undefined) throw new Error("Yêu cầu duyệt đã đổi.");
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(id.slice(5))}/permission`, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(decision),
    });
    return;
  }
  if (await sendScreenChoice(choiceDeps(id), raw, index, label, confirm) !== "sent") {
    throw new Error("Màn hình phiên vừa đổi nên chưa gửi câu trả lời. Xem lại rồi bấm lần nữa.");
  }
}

export async function sendTerminalReply(
  sessionId: string,
  body: ChoiceReply | { text?: string; submit?: boolean; raw?: boolean; key?: string; keys?: string[]; images?: string[]; messageOnly?: boolean },
): Promise<void> {
  await fetchJson(`/api/terminal/${encodeURIComponent(rawSessionId(sessionId))}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function archiveSessionApi(sessionId: string): Promise<{ ok: boolean; sessionId: string; archived: boolean; archivedAt_ms: number | null }> {
  return fetchJson(`/api/sessions/${encodeURIComponent(sessionId)}/archive`, { method: "POST" });
}

export async function unarchiveSessionApi(sessionId: string): Promise<{ ok: boolean; sessionId: string; archived: boolean }> {
  return fetchJson(`/api/sessions/${encodeURIComponent(sessionId)}/unarchive`, { method: "POST" });
}

export async function cleanupIdleSessionsApi(
  action: "archive" | "close",
  minIdleSeconds = 0,
): Promise<{ ok: boolean; action: "archive" | "close"; count: number; ids: string[] }> {
  return fetchJson("/api/sessions/cleanup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, minIdleSeconds }),
  });
}

/** Close the archived sessions only; the ones on the board are left alone. */
export async function closeArchivedSessionsApi(): Promise<{ ok: boolean; count: number; ids: string[] }> {
  return fetchJson("/api/sessions/archived/close", { method: "POST" });
}

export async function putSessionOrderApi(order: string[]): Promise<{ ok: boolean; order: string[] }> {
  return fetchJson("/api/sessions/order", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ order }),
  });
}

export interface StartSessionResult {
  kind: "dialog" | "terminal";
  fallbackReason?: string;
  sessionId: string;
  accountId?: string | null;
  skippedAccounts?: string[];
  skips?: AccountSkip[];
}

// One id per message until it is accepted: pressing Gửi again after a lost reply resends the same message,
// and core drops the copy. Keyed by dialog and content, so editing the text makes a new message.
const unsent = new Map<string, string>();
const newClientId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export async function sendChat(id: string, text: string, images: string[] = [], settings?: TurnSettings, timeoutMs = SEND_TIMEOUT_MS): Promise<{ ok: true }> {
  const key = JSON.stringify([id, text, images, settings ?? null]);
  let clientId = unsent.get(key);
  if (!clientId) unsent.set(key, clientId = newClientId());
  const r = await fetchJson<{ ok: true }>(`/api/chat/sessions/${encodeURIComponent(id)}/messages`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...(images.length ? { images } : {}), settings, clientId }),
  }, timeoutMs);
  unsent.delete(key);
  return r;
}

// The existing modal only calls startSession for its explicit Terminal retry.
// Until it passes kind itself, scope that retry to the failed dialog payload.
let failedDialog: string | undefined;
export async function requestDialog(body: object): Promise<StartSessionResult> {
  failedDialog = undefined;
  try {
    return await fetchJson<StartSessionResult>("/api/chat/sessions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, kind: "dialog" }),
    });
  } catch (error) {
    failedDialog = JSON.stringify(body);
    throw error;
  }
}

/** `account`: an account id, `default`, or null/absent for "Tự chọn". A 409 is an ApiError whose
 *  body carries `blocked: AccountSkip[]`. */
export async function startSession(body: { mode?: string; kind?: "dialog" | "terminal"; role?: "head"; agent: AgentId; cwd: string; prompt?: string; title?: string; account?: string | null; model?: string; effort?: string }): Promise<StartSessionResult> {
  const kind = body.kind ?? (failedDialog === JSON.stringify(body) ? "terminal" : "dialog");
  const result = await fetchJson<StartSessionResult>("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, kind }),
  });
  if (failedDialog === JSON.stringify(body)) failedDialog = undefined;
  return result;
}

/** Sign sessions after they were opened, or rename their signature (the board may do both). */
export async function signSessionsApi(ids: string[], openedBy: OpenedBy): Promise<void> {
  await fetchJson("/api/sessions/sign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, openedBy }) });
}

export async function closeSession(sessionId: string): Promise<{ ok: boolean; sessionId: string; closed: boolean }> {
  if (sessionId.startsWith("chat:")) {
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(sessionId.slice(5))}`, { method: "DELETE" });
    return { ok: true, sessionId, closed: true };
  }
  return fetchJson<{ ok: boolean; sessionId: string; closed: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

/** Cất kế hoạch của đầu não vào done/ (core: DELETE /api/plans/:id). */
export async function retirePlanApi(id: string): Promise<void> {
  await fetchJson(`/api/plans/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface TranscriptRow {
  kind: "user" | "assistant" | "tool" | "unknown";
  text: string;
  clipped?: boolean;
  call?: boolean;
}

export interface TranscriptTurn {
  at: string | null;
  rows: TranscriptRow[];
}

export type TranscriptView =
  | { status: "ok"; turns: TranscriptTurn[]; truncated: boolean }
  | { status: "none" }
  | { status: "cleared" }
  | { status: "too-large" }
  | { status: "not-supported" };

export interface TranscriptPage {
  view: TranscriptView;
  older: string | null;
}

export async function fetchTranscriptPage(
  sessionId: string,
  cwd?: string | null,
  older?: string | null,
  signal?: AbortSignal,
): Promise<TranscriptPage> {
  const params = new URLSearchParams({ session: sessionId });
  if (cwd) params.set("cwd", cwd);
  if (older) params.set("older", older);
  return fetchJson<TranscriptPage>(`/api/transcript/view?${params.toString()}`, { signal });
}

/* ── accounts (core: /api/accounts) ── */

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const acc = (agent: AgentId, id: string) => `/api/accounts/${encodeURIComponent(agent)}/${encodeURIComponent(id)}`;

export interface AddedAccount {
  agent: AgentId;
  accountId: string;
  key: string;
  label: string;
  home: string;
  quotaLimited: boolean;
}

export const addAccount = (body: { agent: AgentId; label: string; quotaLimited: boolean; threshold?: number }) =>
  fetchJson<AddedAccount>("/api/accounts", json("POST", body));

export const openAccountLogin = (agent: AgentId, id: string, deviceAuth = false) =>
  fetchJson<{ sessionId: string; reused: boolean; command: string }>(`${acc(agent, id)}/login`, json("POST", { deviceAuth }));

export const logoutAccount = (agent: AgentId, id: string) => fetchJson<{ ok: true }>(`${acc(agent, id)}/logout`, json("POST", {}));

export interface AccountCheck {
  state: "ok" | "duplicate" | "waiting" | "failed";
  loggedIn: boolean | null;
  identity: { email?: string; plan?: string };
  duplicateOf?: { key: string; label: string };
  loginUrl: string | null;
  sessionId: string | null;
  paneAlive: boolean;
  listed: boolean;
  checkedAt_ms: number;
}

export const checkAccount = (agent: AgentId, id: string) => fetchJson<AccountCheck>(`${acc(agent, id)}/check`, json("POST", {}));

export interface AccountBusy {
  sessions: { id: string; cwd: string; title: string }[];
  jobs: { id: string; cwd: string }[];
}

export const accountBusy = (agent: AgentId, id: string) => fetchJson<AccountBusy>(`${acc(agent, id)}/busy`);

export const deleteAccount = (agent: AgentId, id: string, confirmHome?: string) =>
  fetchJson<{ removed: string; home: string; deleted: boolean }>(acc(agent, id), json("DELETE", confirmHome ? { confirmHome } : {}));

export const reorderAccounts = (agent: AgentId, order: string[]) => fetchJson<{ order: string[] }>("/api/accounts/order", json("PUT", { agent, order }));

export const patchAccount = (agent: AgentId, id: string, patch: { label?: string; quotaLimited?: boolean }) =>
  fetchJson<{ ok: boolean }>(acc(agent, id), json("PATCH", patch));

export async function fetchSessionOrder(): Promise<string[]> {
  const r = await fetchJson<{ order: string[] }>("/api/sessions/order");
  return Array.isArray(r.order) ? r.order : [];
}

/** Huy's answers to a plan's questions, written into the plan file by the core. */
export async function answerPlanApi(planId: string, answers: Record<string, string>, mailbox = false): Promise<{ ok: boolean }> {
  return fetchJson(`/api/plans/${encodeURIComponent(planId)}/answers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ answers, mailbox }),
  });
}

/* ── session git changes & Groq summary (core: /api/session/:id/changes*) ── */

export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted";

export interface SessionFileChange {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  staged: boolean;
  untracked: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface SessionChanges {
  sessionId: string;
  cwd: string;
  isRepo: boolean;
  branch: string | null;
  clean: boolean;
  files: SessionFileChange[];
  summary: { files: number; additions: number; deletions: number };
  truncated: boolean;
}

export interface SessionFileDiff {
  sessionId: string;
  cwd: string;
  path: string;
  status: ChangeStatus | "clean";
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export interface SessionChangesSummary {
  sessionId: string;
  cwd: string;
  branch: string | null;
  source: "groq" | "fallback" | "clean";
  provider: "groq" | "groq-backup" | null;
  model: string | null;
  cached: boolean;
  durationMs: number;
  hash: string;
  headline: string;
  bullets: string[];
  safety: { ok: boolean; note: string; flags: string[] };
  stats: { files: number; additions: number; deletions: number };
}

export async function fetchSessionChanges(sessionId: string): Promise<SessionChanges> {
  return fetchJson<SessionChanges>(`/api/session/${encodeURIComponent(sessionId)}/changes`);
}

export async function fetchSessionFileDiff(sessionId: string, relPath: string): Promise<SessionFileDiff> {
  const qs = new URLSearchParams({ path: relPath });
  return fetchJson<SessionFileDiff>(`/api/session/${encodeURIComponent(sessionId)}/changes/diff?${qs.toString()}`);
}

export async function fetchSessionChangesSummary(sessionId: string, refresh = false): Promise<SessionChangesSummary> {
  const qs = refresh ? "?refresh=1" : "";
  return fetchJson<SessionChangesSummary>(`/api/session/${encodeURIComponent(sessionId)}/changes/summary${qs}`);
}

/* ── session timeline checkpoints (core: /api/session/:id/timeline*) ── */

export interface TimelineFileMeta {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface TimelineGroqSummary {
  source: "groq" | "fallback";
  headline: string;
  bullets: string[];
}

export interface TimelinePointSummary {
  pointId: string;
  at: number;
  trigger: "turn" | "manual";
  label: string;
  branch: string | null;
  hash: string;
  summary: { files: number; additions: number; deletions: number };
  files: TimelineFileMeta[];
  groq?: TimelineGroqSummary;
}

export interface TimelinePoint extends TimelinePointSummary {
  diffs: Record<string, { binary: boolean; truncated: boolean; diff: string }>;
}

export async function fetchSessionTimeline(sessionId: string): Promise<{ sessionId: string; cwd: string; points: TimelinePointSummary[] }> {
  return fetchJson(`/api/session/${encodeURIComponent(sessionId)}/timeline`);
}

export async function fetchSessionTimelinePoint(sessionId: string, pointId: string): Promise<{ sessionId: string; point: TimelinePoint }> {
  return fetchJson(`/api/session/${encodeURIComponent(sessionId)}/timeline/${encodeURIComponent(pointId)}`);
}

export async function captureSessionTimelinePoint(
  sessionId: string,
  label?: string,
): Promise<{ sessionId: string; created: boolean; point: TimelinePoint | null; reason?: string }> {
  return fetchJson(`/api/session/${encodeURIComponent(sessionId)}/timeline`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(label ? { label } : {}),
  });
}

export async function summarizeSessionTimelinePoint(
  sessionId: string,
  pointId: string,
  refresh = false,
): Promise<{ sessionId: string; cached: boolean; point: TimelinePoint }> {
  return fetchJson(`/api/session/${encodeURIComponent(sessionId)}/timeline/${encodeURIComponent(pointId)}/summarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh }),
  });
}

export interface ExternalHeadInfo {
  sessionId: string;
  agent: string;
  accountLabel: string;
  profileName: string | null;
  state: "working" | "waiting" | "idle";
  lastLine: string | null;
  updatedAt_ms: number | null;
  canFocus: boolean;
  windowOpen: boolean;
  windowTitle: string | null;
}

export async function fetchExternalHeads(): Promise<Record<string, ExternalHeadInfo>> {
  const data = await fetchJsonOptional<{ heads: Record<string, ExternalHeadInfo> }>("/api/external-heads");
  return data?.heads ?? {};
}

export async function focusExternalHeadWindow(
  payload: { agent?: string; profileName?: string | null; title?: string | null },
): Promise<{ ok: boolean; reason?: string; windowTitle?: string }> {
  try {
    return await fetchJson("/api/external-heads/focus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, reason: "Không gọi được máy chủ" };
  }
}

export interface AcpAgentStatus {
  id: string;
  name: string;
  bin: string;
  argv: string[];
  model?: string | null;
  enabled: boolean;
  installed: boolean;
  binPath: string | null;
}

export async function fetchAcpAgents(): Promise<AcpAgentStatus[]> {
  const data = await fetchJsonOptional<{ agents: AcpAgentStatus[] }>("/api/acp-agents");
  return data?.agents ?? [];
}

export async function saveAcpAgent(payload: {
  id?: string;
  name: string;
  bin: string;
  argv: string[];
  model?: string | null;
  enabled?: boolean;
}): Promise<{ ok: true; agent: AcpAgentStatus } | { ok: false; error: string }> {
  try {
    return await fetchJson("/api/acp-agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Không lưu được agent ACP." };
  }
}

export async function deleteAcpAgent(id: string): Promise<boolean> {
  try {
    await fetchJson(`/api/acp-agents/${encodeURIComponent(id)}`, { method: "DELETE" });
    return true;
  } catch {
    return false;
  }
}

export async function probeAcpAgent(bin: string): Promise<{ installed: boolean; binPath: string | null }> {
  try {
    return await fetchJson("/api/acp-agents/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bin }),
    });
  } catch {
    return { installed: false, binPath: null };
  }
}
