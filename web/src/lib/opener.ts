/** Who opened a session. null: the caller did not sign; absent: an older core. */
export interface OpenedBy {
  agent: string;
  sessionId?: string;
  note?: string;
  /** what the board calls the group this opener leads */
  name?: string;
}

export function openerLabel(by: OpenedBy | null | undefined): string | null {
  if (by === undefined) return null;
  if (by === null) return "không rõ ai mở";
  return `${by.agent} mở${by.sessionId ? ` (${by.sessionId.slice(0, 8)})` : ""}`;
}

export function openerTitle(by: OpenedBy | null | undefined): string | undefined {
  return by ? [by.agent, by.sessionId, by.note].filter(Boolean).join(" - ") : undefined;
}

export const HUY_NOTE = "Huy ghi trên bảng";

/** The name signed for the group under a head, by any of the sessions it opened. */
export function headName(headId: string, all: { openedBy?: OpenedBy | null }[]): string | null {
  return all.find((s) => s.openedBy?.sessionId === headId && s.openedBy.name)?.openedBy?.name ?? null;
}

export interface NameDraft {
  name: string;
  /** list the group under a conductor */
  asHead: boolean;
  /** the conductor's session id; empty: keep the one it has, or make one */
  headId: string;
}

export function nameDraft(previous: OpenedBy | null, title: string): NameDraft {
  return { name: title, asHead: previous === null || Boolean(previous.sessionId), headId: previous?.sessionId ?? "" };
}

/** What Huy typed, as the signature sent to core. A name an agent signed keeps its agent and note. */
export function signatureFor(draft: NameDraft, previous: OpenedBy | null, newId: () => string): OpenedBy {
  const name = draft.name.replace(/\s+/g, " ").trim().slice(0, 60);
  const own = previous !== null && previous.note !== HUY_NOTE;
  const out: OpenedBy = { agent: own ? previous.agent : name.slice(0, 40).trim(), name };
  if (draft.asHead) out.sessionId = draft.headId.trim() || previous?.sessionId || newId();
  const note = own ? previous.note : HUY_NOTE;
  if (note) out.note = note;
  return out;
}

/** Core's ids: a chat row's uid carries a `chat:` prefix on the board. */
export const signIds = (uids: string[]): string[] => uids.map((u) => (u.startsWith("chat:") ? u.slice(5) : u));

/** Dialogs carry a UI prefix; signatures and plans always use the raw API UUID. */
export const sessionId = (uid: string): string => uid.startsWith("chat:") ? uid.slice(5) : uid;
export const parentId = (s: { role?: string; handedOffTo?: string; openedBy?: OpenedBy | null }): string | null => s.role === "head" || s.handedOffTo ? null : s.openedBy?.sessionId ?? null;
export const headLabel = (s: { role?: string; handedOffTo?: string; openedBy?: OpenedBy | null } | null): string | null => s?.role === "head" ? `(do ${s.openedBy?.agent ?? "Huy"} mở)` : null;

/** Counts describe the children; the highlighted conductor is shown separately. */
export function formatHeadLine(agent: string, total: number, running: number, head: { status: string; role?: string; openedBy?: OpenedBy | null } | null): string {
  const children = Math.max(0, total - (head ? 1 : 0));
  const activeChildren = Math.max(0, running - (head?.status === "running" ? 1 : 0));
  return `${agent} - ${children} phiên con - ${activeChildren} đang chạy${headLabel(head) ? ` ${headLabel(head)}` : ""}`;
}
