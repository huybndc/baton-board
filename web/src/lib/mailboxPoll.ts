// Which mailboxes the board polls, and how often (weak mobile network, 19/12).
/** How often the board re-reads mailboxes of finished reports (handoff target, retired flag rarely change). */
export const COLD_MAILBOX_MS = 60_000;

/** Mailboxes to poll every few seconds (heads on the board, open reports) and the rest (finished reports). */
export function mailboxIds(heads: string[], boards: { head: string; state: string; ownerHead?: string }[], owner: (head: string) => string): { hot: string[]; cold: string[] } {
  const ids = (b: { head: string; ownerHead?: string }) => [b.head, b.ownerHead ?? owner(b.head)];
  const open = (b: { state: string }) => b.state === "working" || b.state === "ready";
  const hot = [...new Set([...heads, ...boards.filter(open).flatMap(ids)])];
  const live = new Set(hot);
  const cold = [...new Set(boards.filter(b => !open(b)).flatMap(ids))].filter(id => !live.has(id));
  return { hot, cold };
}

/** This tick's mailboxes: cold ones only when they were last read COLD_MAILBOX_MS ago (or never). */
export function pollIds(hot: string[], cold: string[], now: number, coldAt: number): { ids: string[]; withCold: boolean } {
  const withCold = cold.length > 0 && (coldAt === 0 || now - coldAt >= COLD_MAILBOX_MS);
  return { ids: withCold ? [...hot, ...cold] : hot, withCold };
}
