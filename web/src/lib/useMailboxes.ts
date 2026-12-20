import { useCallback, useEffect, useRef, useState } from "react";
import { readBox, type Box, type Mail } from "./mailbox";
import { pollIds } from "./mailboxPoll";

/** `ids` are polled every 2.5 s; `rare` (finished reports) once a minute. Nothing is polled while the tab is hidden. */
export function useMailboxes(ids: string[], rare: string[], selected: string, live: boolean) {
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  const recordSent = (head: string, message: Mail) => {
    setBoxes(prev => {
      const box = prev[head];
      if (!box || box.messages?.some(m => m.id === message.id)) return prev;
      return { ...prev, [head]: { ...box, messages: [...(box.messages ?? []), message], preview: message.text, previewAt: message.at } };
    });
  };
  const keys = JSON.stringify(ids);
  const rareKeys = JSON.stringify(rare);
  const rareBoxes = useRef<Record<string, Box>>({});
  const rareAt = useRef({ keys: "", at: 0 });
  useEffect(() => {
    if (!live || (keys === "[]" && rareKeys === "[]")) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let busy = false;
    if (rareAt.current.keys !== rareKeys) rareAt.current = { keys: rareKeys, at: 0 };
    const later = () => { window.clearTimeout(timer); if (!controller.signal.aborted) timer = window.setTimeout(poll, 2500); };
    const poll = async () => {
      // A hidden phone tab keeps no radio busy; coming back polls at once (visibilitychange below).
      if (busy) return;
      if (document.visibilityState === "hidden") return later();
      busy = true;
      try {
        const rareIds = JSON.parse(rareKeys) as string[];
        // The head being read gets its full box every tick, even when its reports are all finished.
        const hot = [...new Set([...(JSON.parse(keys) as string[]), ...(rareIds.includes(selected) ? [selected] : [])])];
        const plan = pollIds(hot, rareIds.filter(id => !hot.includes(id)), Date.now(), rareAt.current.at);
        const pending = new Map<string, Promise<Box>>();
        const load = (id: string) => {
          let request = pending.get(id);
          if (!request) { request = readBox(id, true, controller.signal); pending.set(id, request); }
          return request;
        };
        const follow = async (id: string) => {
          const seen = new Set<string>();
          while (!seen.has(id)) {
            seen.add(id);
            const box = await load(id);
            if (!box.handedOffTo) return id;
            id = box.handedOffTo;
          }
          return null;
        };
        await Promise.all(plan.ids.map(follow));
        const entries = await Promise.all([...pending].map(async ([id, promise]) => [id, await promise] as const));
        if (plan.withCold) {
          const fast = new Set(hot);
          rareBoxes.current = Object.fromEntries(entries.filter(([id]) => !fast.has(id)));
          rareAt.current = { keys: rareKeys, at: Date.now() };
        }
        const next: Record<string, Box> = { ...rareBoxes.current, ...Object.fromEntries(entries) };
        if (pending.has(selected)) {
          const target = await follow(selected);
          if (target) next[target] = await readBox(target, false, controller.signal);
        }
        if (!controller.signal.aborted) { setBoxes(next); setError(""); }
      } catch {
        if (!controller.signal.aborted) setError("Không đọc được hộp thư.");
      } finally {
        busy = false;
        later();
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") { window.clearTimeout(timer); void poll(); } };
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [keys, rareKeys, selected, live, version]);
  return { boxes, error, reload, recordSent };
}
