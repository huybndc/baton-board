import type { DialogOptions } from "../../../shared/dialogOptions";
import type { OpenedBy } from "./opener.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "../fixtures/data";
import { dialogConfirmation, type DialogApproval } from "./choice.ts";
import { fetchJson, requestDialog, type StartSessionResult } from "./batonApi.ts";
import { followChat } from "./chatStream.ts";
import { applyEvent, chatStatus, emptyChat, withBackground, withChatStatus, type ChatStatus, type ChatEvent, type ChatState, type ChatView } from "./chatModel.ts";

export interface ChatSummary extends ChatStatus {
  /** who opened the dialog; absent on an older core */
  openedBy?: OpenedBy | null;
  handedOffTo?: string;
  originalOpenedBy?: OpenedBy | null;
  role?: "head";
  level?: number | null;
  id: string;
  terminalId?: string | null;
  agent: string;
  cwd: string;
  model: string | null;
  effort?: string;
  mode: string;
  account: string | null;
  title: string | null;
  status?: ChatState | "co-the-treo";
  attention?: string;
  quotaResetsAt_sec?: number;
  createdAt: number;
  updatedAt: number;
  approval?: DialogApproval | null;
  lastMessage?: Session["lastMessage"];
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const base = (id: string): string => `/api/chat/sessions/${encodeURIComponent(id)}`;

/** Agents whose chat driver is merged in core; add an id here when its driver lands. */
export const CHAT_AGENTS: readonly string[] = ["claude", "codex", "copilot", "antigravity"];
/** agy's headless mode never asks: what needs permission is refused and shows up as an error. */
export const NO_ASK_AGENTS: readonly string[] = ["antigravity"];

export const listChats = (): Promise<{ sessions: ChatSummary[] }> => fetchJson("/api/chat/sessions");

// The pre-Orca modal navigates to /chat unconditionally. Reuse the fallback
// session instead of creating a second worker or subscribing to a nonexistent chat.
let fallbackTerminal: string | undefined;
export const createChat = async (b: { agent?: string; cwd: string; model?: string; mode?: string; title?: string; prompt?: string; account?: string }): Promise<StartSessionResult> => {
  const result = await requestDialog(b);
  if (result.kind === "terminal") fallbackTerminal = result.sessionId;
  return result;
};
export const dialogOptions = (id: string): Promise<{ options: DialogOptions | null }> => fetchJson(`${base(id)}/options`);
export { sendChat } from "./batonApi.ts";
export const answerChat = (id: string, reqId: string, allow: boolean, answers?: Record<string, string>): Promise<{ ok: true }> =>
  fetchJson(`${base(id)}/permission`, json({ reqId, allow, answers }));
export const interruptChat = (id: string): Promise<{ ok: boolean }> => fetchJson(`${base(id)}/interrupt`, json({}));
export const closeChat = (id: string): Promise<{ ok: true }> => fetchJson(base(id), { method: "DELETE" });

/** Snapshot first, then the live stream from where the snapshot stopped. */
export function useChat(id: string | null, snapshotAt?: number): { view: ChatView; meta: ChatSummary | null; error: string | null } {
  const [view, setView] = useState<ChatView>(emptyChat);
  const [meta, setMeta] = useState<ChatSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const push = useCallback((e: ChatEvent) => setView((v) => applyEvent(v, e)), []);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let dead = false;
    if (snapshotAt === undefined || !id) {
      setView(emptyChat());
      setMeta(null);
    }
    setError(null);
    seq.current = 0;
    if (!id) return;
    if (id === fallbackTerminal && snapshotAt === undefined && location.pathname === "/chat/" + id) {
      location.replace("/session/" + encodeURIComponent(id) + "?tab=terminal");
      return;
    }
    fetchJson<ChatSummary & { events: ChatEvent[] }>(base(id))
      .then((snap) => {
        if (dead) return;
        const { events, ...m } = snap;
        setMeta(m);
        // Old `state` lines in the log are history, not liveness: core's own state wins.
        setView(withChatStatus(events.reduce(applyEvent, emptyChat()), m));
        seq.current = events.at(-1)?.seq ?? 0;
        // Closed conductor cards need a snapshot, without a permanent SSE connection each.
        if (snapshotAt !== undefined) return;
        stop = followChat(since => `${base(id)}/events?since=${since}`, seq.current, {
          // Core sends `status` after its backlog (also on every reconnect) and after each state change.
          status: (status) => { if (!dead) setView(v => withChatStatus(v, status)); },
          event: (e) => { if (!dead) push(e); },
        });
      })
      .catch((e: unknown) => !dead && setError(e instanceof Error ? e.message : "Không mở được hộp thoại"));
    return () => {
      dead = true;
      stop?.();
    };
  }, [id, push, snapshotAt]);

  return { view, meta, error };
}

const AGENT_OF: Record<string, string> = { claude: "claude", codex: "codex", copilot: "copilot", antigravity: "antigravity" };
export const CHAT_UID = "chat:";

/** A chat dialog shaped as a terminal session so the overview can list both the same way. */
export function chatAsSession(c: ChatSummary): Session {
  const { status, background } = withBackground(
    c.attention === "quota" && !c.approval ? "quota" : chatStatus(c.state), c.background,
  );
  return {
    kind: "dialog",
    uid: `${CHAT_UID}${c.id}`,
    model: c.model, mode: c.mode,
    openedBy: c.openedBy,
    role: c.role, level: c.level,
    handedOffTo: c.handedOffTo, originalOpenedBy: c.originalOpenedBy,
    agent: (AGENT_OF[c.agent] ?? "claude") as Session["agent"],
    accountId: c.account,
    dir: c.cwd.split("/").filter(Boolean).at(-1) ?? c.cwd,
    rawCwd: c.cwd,
    status,
    stalled: status === "running" && c.status === "co-the-treo",
    quotaResetsAt_sec: c.quotaResetsAt_sec,
    background,
    since: background ? `còn ${background} lệnh nền` : "",
    summary: (c.approval && !c.approval.preview.startsWith("Bash(") ? c.approval.preview : c.title) ?? "Hộp thoại mới",
    lines: c.approval ? [c.approval.preview] : [],
    screen: c.approval ? dialogConfirmation(c.approval) : undefined,
    lastMessage: c.lastMessage,
    createdAt_ms: c.createdAt,
    activityAt_ms: c.updatedAt,
  };
}

export function boardSessions(terminals: Session[], chats: ChatSummary[]): Session[] {
  // Core reserves a dialog while its terminal is open, even when the CLI is idle.
  // Keep the dialog identity for plans, pins and tabs. Only B knows the live state.
  const byId = new Map(terminals.map(t => [t.uid, t]));
  const owners = new Map<string, string>();
  const dialogs = chats.map(chat => {
    const a = chatAsSession(chat);
    const b = chat.terminalId && byId.get(chat.terminalId);
    if (!b) return a;
    owners.set(b.uid, chat.id);
    const last = b.lines.at(-1);
    return {
      ...a, terminalId: b.uid, status: b.status, stalled: b.stalled, background: b.background,
      since: b.since, quotaResetsAt_sec: b.quotaResetsAt_sec, activityAt_ms: b.activityAt_ms,
      lines: b.lines, screen: b.screen, ansiScreen: b.ansiScreen, interactiveMenu: b.interactiveMenu,
      lastMessage: last ? { text: last, at: b.activityAt_ms ?? chat.updatedAt } : b.lastMessage,
    };
  });
  const rows = [...terminals.filter(t => !owners.has(t.uid)), ...dialogs];
  if (!owners.size) return rows;
  // A child started inside the terminal belongs under the same conductor.
  return rows.map(row => {
    const by = row.openedBy;
    const parent = by?.sessionId && owners.get(by.sessionId);
    return by && parent ? { ...row, openedBy: { ...by, sessionId: parent } } : row;
  });
}

/** Terminal requests, including permission answers, must use the real tmux id. */
export function terminalSession(row: Session): Session {
  return row.terminalId ? { ...row, uid: row.terminalId, kind: "terminal" } : row;
}

export function boardPins(order: string[], rows: Session[]): string[] {
  const ids = new Map(rows.map(s => [s.uid, s.uid]));
  for (const s of rows) if (s.terminalId) ids.set(s.terminalId, s.uid);
  return [...new Set(order.flatMap(id => ids.get(id) ?? []))];
}
