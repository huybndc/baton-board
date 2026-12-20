import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../fixtures/data";
import { fetchSessionUsage, type SessionUsage } from "./batonApi";
import { visibleSessionIdsKey } from "./tokenUsage";

export const USAGE_POLL_INTERVAL_MS = 30_000;

const DEMO_USAGE: Record<string, SessionUsage> = {
  a3f9: {
    sessionId: "a3f9",
    agent: "claude",
    input: 254_639,
    output: 35_894,
    thinking: 21_947,
    cache_read: 4_909_007,
    cache_write: 0,
    total: 312_480,
    calls: 34,
  },
  e118: {
    sessionId: "e118",
    agent: "antigravity",
    input: 82_347,
    output: 2_071,
    thinking: 606,
    cache_read: 86_380,
    cache_write: 0,
    total: 85_024,
    calls: 3,
  },
  "7be2": {
    sessionId: "7be2",
    agent: "codex",
    input: 33_410,
    output: 6_120,
    thinking: 2_470,
    cache_read: 190_000,
    cache_write: 0,
    total: 42_000,
    calls: 11,
  },
  c04d: {
    sessionId: "c04d",
    agent: "copilot",
    input: 14_920,
    output: 3_080,
    thinking: 0,
    cache_read: 28_500,
    cache_write: 0,
    total: 18_000,
    calls: 6,
  },
  "ov-1": {
    sessionId: "ov-1",
    agent: "claude",
    input: 254_639,
    output: 35_894,
    thinking: 21_947,
    cache_read: 4_909_007,
    cache_write: 0,
    total: 312_480,
    calls: 34,
  },
  "ov-2": {
    sessionId: "ov-2",
    agent: "codex",
    input: 33_410,
    output: 6_120,
    thinking: 2_470,
    cache_read: 190_000,
    cache_write: 0,
    total: 42_000,
    calls: 11,
  },
  "ov-3": {
    sessionId: "ov-3",
    agent: "antigravity",
    input: 82_347,
    output: 2_071,
    thinking: 606,
    cache_read: 86_380,
    cache_write: 0,
    total: 85_024,
    calls: 3,
  },
};

/**
 * Polls GET /api/session/:id/usage every 30 seconds, strictly limited to currently visible sessions.
 */
export function useSessionUsage(
  visibleSessions: readonly Session[],
  isLive: boolean,
  intervalMs = USAGE_POLL_INTERVAL_MS,
): Record<string, SessionUsage> {
  const [liveUsage, setLiveUsage] = useState<Record<string, SessionUsage>>({});
  const sessionsRef = useRef<readonly Session[]>(visibleSessions);
  sessionsRef.current = visibleSessions;

  const visibleKey = useMemo(
    () => visibleSessionIdsKey(visibleSessions.map((s) => s.uid)),
    [visibleSessions],
  );

  useEffect(() => {
    if (!isLive || !visibleKey) return;
    let cancelled = false;

    const pollVisible = async () => {
      const targets = sessionsRef.current;
      if (targets.length === 0) return;

      const settled = await Promise.all(
        targets.map(async (s) => {
          const usage = await fetchSessionUsage(s.uid, { cwd: s.rawCwd, agent: s.agent });
          return [s.uid, usage] as const;
        }),
      );
      if (cancelled) return;

      setLiveUsage((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [id, usage] of settled) {
          if (!usage) continue;
          const old = prev[id];
          if (
            !old ||
            old.total !== usage.total ||
            old.calls !== usage.calls ||
            old.input !== usage.input ||
            old.output !== usage.output ||
            old.thinking !== usage.thinking ||
            old.cache_read !== usage.cache_read ||
            old.cache_write !== usage.cache_write
          ) {
            next[id] = usage;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    void pollVisible();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void pollVisible();
      }
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isLive, visibleKey, intervalMs]);

  return isLive ? liveUsage : DEMO_USAGE;
}
