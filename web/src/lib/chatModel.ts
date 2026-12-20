// Hộp thoại: biến luồng sự kiện chung của core thành danh sách khối để vẽ.
import type { TurnSettings } from "../../../shared/dialogOptions";
import type { SessionStatus } from "../fixtures/data";

/** `interrupted` comes only from core (snapshot/status frame): the last turn never finished and nothing runs it now. */
export type ChatState = "idle" | "working" | "waiting" | "closed" | "interrupted";

export type ChatEvent = { seq: number; at: number } & (
  | { t: "init"; sessionId: string; model: string; permissionMode: string }
  | { t: "turn_settings"; settings: TurnSettings }
  | { t: "user"; text: string }
  | { t: "text_delta"; text: string }
  | { t: "thinking_delta"; text: string }
  | { t: "text"; text: string }
  | { t: "thinking" }
  | { t: "tool_use"; id: string; name: string; input: unknown }
  | { t: "tool_result"; id: string; output: string; isError: boolean }
  | { t: "permission"; reqId: string; tool: string; input: unknown; toolUseId: string | null }
  | { t: "permission_done"; reqId: string; allow: boolean }
  | { t: "turn_end"; ok: boolean; costUsd: number | null; result: string }
  | { t: "state"; state: ChatState }
  | { t: "error"; message: string }
);

export type ChatItem = { at?: number } & (
  | { k: "user"; text: string }
  | { k: "text"; text: string }
  | { k: "thinking" }
  | { k: "tool"; id: string; name: string; input: unknown; result: { output: string; isError: boolean } | null }
  | { k: "permission"; reqId: string; tool: string; input: unknown; decision: "allow" | "deny" | null }
  | { k: "turn"; ok: boolean; costUsd: number | null }
  | { k: "error"; message: string });

export interface ChatStatus {
  state: ChatState;
  background?: number;
  queuedCount?: number;
  queued?: string[];
}

export interface ChatView extends ChatStatus {
  items: ChatItem[];
  /** Text still arriving (not yet a full block). */
  live: string;
  liveAt?: number;
  model: string;
  settings?: TurnSettings;
  lastSeq: number;
}

export const emptyChat = (): ChatView => ({ items: [], live: "", state: "idle", model: "", lastSeq: 0 });

/** GET and every SSE status are authoritative, including after a login switch. */
export function withChatStatus(view: ChatView, status: ChatStatus): ChatView {
  const { state, background = 0, queued = [], queuedCount = queued.length } = status;
  return { ...view, state, background, queued, queuedCount };
}

/** How a chat shows in the session list: an interrupted turn is never "done". */
export function chatStatus(state: ChatState, background = 0): SessionStatus {
  const status: SessionStatus = state === "working" ? "running" : state === "waiting" ? "review" : state === "interrupted" ? "interrupted" : "idle";
  return withBackground(status, background).status;
}

/** A finished turn whose commands still run is not done. States that need Huy keep their label. */
export function withBackground(status: SessionStatus, count: number | undefined): { status: SessionStatus; background: number } {
  return status === "idle" && count ? { status: "running", background: count } : { status, background: 0 };
}

export function applyEvent(v: ChatView, e: ChatEvent): ChatView {
  if (e.seq <= v.lastSeq) return v;
  const next: ChatView = { ...v, lastSeq: e.seq };
  switch (e.t) {
    case "init":
      return { ...next, model: e.model };
    case "turn_settings":
      return { ...next, model: e.settings.model, settings: e.settings };
    case "user":
      return { ...next, items: [...v.items, { k: "user", at: e.at, text: e.text }], live: "" };
    case "text_delta":
      return { ...next, live: v.live + e.text, liveAt: v.live ? v.liveAt : e.at };
    case "text":
      return { ...next, live: "", items: [...v.items, { k: "text", at: e.at, text: e.text }] };
    case "thinking":
      return { ...next, items: [...v.items, { k: "thinking", at: e.at }] };
    case "tool_use":
      return { ...next, live: "", items: [...v.items, { k: "tool", at: e.at, id: e.id, name: e.name, input: e.input, result: null }] };
    case "tool_result":
      return { ...next, items: v.items.map((i) => (i.k === "tool" && i.id === e.id ? { ...i, result: { output: e.output, isError: e.isError } } : i)) };
    case "permission":
      return { ...next, items: [...v.items, { k: "permission", at: e.at, reqId: e.reqId, tool: e.tool, input: e.input, decision: null }] };
    case "permission_done":
      return { ...next, items: v.items.map((i) => (i.k === "permission" && i.reqId === e.reqId ? { ...i, decision: e.allow ? "allow" : "deny" } : i)) };
    case "turn_end":
      return { ...next, live: "", items: [...v.items, { k: "turn", at: e.at, ok: e.ok, costUsd: e.costUsd }] };
    case "state":
      return { ...next, state: e.state };
    case "error":
      return { ...next, items: [...v.items, { k: "error", at: e.at, message: e.message }] };
    default:
      return next;
  }
}

export const replay = (events: ChatEvent[]): ChatView => events.reduce(applyEvent, emptyChat());

export function messageTime(at: number | null | undefined) {
  if (typeof at !== "number") return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const two = (value: number) => String(value).padStart(2, "0");
  const label = `${two(date.getHours())}:${two(date.getMinutes())}`;
  const day = `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
  return { label, title: `${day} - ${label}:${two(date.getSeconds())}`, iso: date.toISOString() };
}

/** One line that says what a tool call does, from its input. */
export function toolLabel(name: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
  const s = pick("command") || pick("file_path") || pick("path") || pick("pattern") || pick("url") || pick("description");
  return s ? s.split("\n")[0].slice(0, 140) : name;
}
