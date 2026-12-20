import { fetchJson } from "./batonApi.ts";
import { detailPath } from "./detailTabs.ts";

export async function chatTerminal(id: string, refresh: (scope: "sessions") => Promise<void>, terminalId?: string): Promise<string> {
  if (terminalId) return detailPath(terminalId, "terminal");
  const { sessionId } = await fetchJson<{ sessionId: string }>(`/api/chat/sessions/${encodeURIComponent(id)}/terminal`, { method: "POST" });
  // Wait for both lists before routing to a newly created terminal. SSE can arrive later.
  await refresh("sessions");
  return detailPath(sessionId, "terminal");
}
