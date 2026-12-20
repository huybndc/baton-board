import { agents, type Session } from "../fixtures/data.ts";
import { sessionId } from "./opener.ts";

export function conductorName(s: Session): string {
  const account = s.accountLabel || s.accountId;
  return [agents[s.agent].name, account].filter(Boolean).join(" ");
}

export function handoffLabel(s: Pick<Session, "uid" | "handedOffTo">, all: Session[]): string | null {
  if (!s.handedOffTo) return null;
  const target = all.find(row => sessionId(row.uid) === s.handedOffTo);
  return `Đã bàn giao cho ${target ? conductorName(target) : s.handedOffTo.slice(0, 8)}`;
}

export function handoffSource(s: Session | null, all: Session[], previousBox?: { handedOffTo?: string | null }): string | null {
  if (!s) return null;
  const old = all.find(row => row.handedOffTo === sessionId(s.uid));
  if (old) return conductorName(old);
  // An external conductor has no session row; its retired mailbox is authoritative.
  if (previousBox?.handedOffTo === sessionId(s.uid)) return s.openedBy?.name || s.openedBy?.agent || s.openedBy?.sessionId || null;
  return null;
}
