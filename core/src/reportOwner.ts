/** Read-only projection: retain a report's source id for decisions, expose its current display head. */
export function reportOwnerId(source: string, graph: Record<string, {role?: string; openedBy?: {sessionId?: string} | null}>, transfers: Record<string, {to: string}>): string {
  const seen = new Set<string>();
  let id = source;
  while (!seen.has(id)) {
    seen.add(id);
    const row = graph[id];
    const next = transfers[id]?.to ?? (row?.role === 'head' ? null : row?.openedBy?.sessionId);
    if (!next) return id;
    id = next;
  }
  return source;
}
