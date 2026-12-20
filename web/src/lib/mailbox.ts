import type { AgentId, DisplayAgentId, Session } from "../fixtures/data";
import type { HeadBand } from "./mindMap";
import { fetchJson } from "./batonApi";

export interface Mail {
  id: number;
  author: "huy" | "head";
  text: string;
  at: number;
  deliveredAt: number | null;
}
export interface Box {
  handedOffTo?: string | null;
  presence: "offline" | "hook" | "listen";
  preview: string;
  previewAt?: number | null;
  pending: number;
  mascot: AgentId | null;
  name: string | null;
  retired: boolean;
  messages?: Mail[];
}
export const presenceLabels = { offline: "Chưa kết nối", hook: "Đang làm, đọc tin sau lượt này", listen: "Nhận tin ngay" };
export const mascotChoices: AgentId[] = ["claude", "codex", "copilot", "antigravity"];

export function headMascot(head: HeadBand, sessions: Session[], box?: Box): DisplayAgentId {
  if (box?.mascot) return box.mascot;
  if (head.brain) return head.brain.agent;
  const agent = sessions.find(s => s.openedBy?.sessionId === head.id)?.openedBy?.agent.toLowerCase() ?? "";
  return mascotChoices.find(id => agent.includes(id)) ?? (agent.includes("agy") ? "antigravity" : "shell");
}

const path = (id: string) => `/api/mailbox/${encodeURIComponent(id)}`;
export const readBox = (id: string, summary: boolean, signal: AbortSignal) =>
  fetchJson<Box>(path(id) + (summary ? "?summary=1" : ""), { signal });
export const postBox = (id: string, action: "send" | "profile" | "retire", data: object) =>
  fetchJson<{ ok: true; head?: string; message?: Mail }>(path(id) + "/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
