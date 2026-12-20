import { boardResource } from "./boardEvents";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchJson } from "./batonApi";
import type { Board } from "./conductorView";

export interface ConductorState {
  boards: Board[];
  skip: (head: string) => Promise<void>;
  /** accept the report, or send it back with what is missing; rejects with core's reason */
  decide: (head: string, accept: boolean, note?: string) => Promise<void>;
}

export function useConductor(): ConductorState {
  const [boards, setBoards] = useState<Board[]>([]);
  const resource = useMemo(() => boardResource(["conductor"], async () => {
    const d = await fetchJson<{ boards: Board[] }>("/api/conductor");
    setBoards(old => JSON.stringify(old) === JSON.stringify(d.boards) ? old : d.boards);
  }), []);
  useEffect(resource.subscribe, [resource]);
  const load = resource.refresh;
  const decide = useCallback(
    async (head: string, accept: boolean, note?: string) => {
      await fetchJson(`/api/conductor/${encodeURIComponent(head)}/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accept, ...(note ? { note } : {}) }) });
      await load();
    },
    [load],
  );
  const skip = useCallback(async (head: string) => {
    await fetchJson(`/api/conductor/${encodeURIComponent(head)}/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({action:"skip"}) });
    await load();
  }, [load]);
  return { boards, decide, skip };
}
