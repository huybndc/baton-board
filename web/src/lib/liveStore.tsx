import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  multiAccountQuotas,
  overviewQuotas,
  overviewSessions,
  quotas as demoQuotas,
  sessions as demoSessions,
  type AgentId,
  type Quota,
  type QuotaAccount,
  type Session,
} from "../fixtures/data";
import {
  archiveSessionApi,
  cleanupIdleSessionsApi,
  closeArchivedSessionsApi,
  fetchArchivedSessions,
  fetchSessionSnapshot,
  fetchQuotaSnapshot,
  fetchPlans,
  putAllStandby,
  putAutoArchiveMinutes,
  putBatonPolicy,
  putManualUsage,
  putSessionOrderApi,
  unarchiveSessionApi,
  type BatonStatusAgent,
  type BatonStatusResponse,
  type PendingAccountRow,
  type RateLimitsResponse,
} from "./batonApi";
import { boardResource } from "./boardEvents";
import { boardPins, boardSessions, closeChat, listChats, type ChatSummary } from "./chatApi";
import { CONNECT_GRACE_MS, type DataConnection } from "./connection";
import type { PlanRow } from "./sessionGroups.ts";
import { useDemo } from "../components/ui";

const PREFS_KEY = "baton:quota-prefs";
const AGENT_ORDER: AgentId[] = ["claude", "antigravity", "codex", "copilot"];
const DEFAULT_THRESHOLDS: Record<AgentId, number> = { claude: 90, antigravity: 90, codex: 80, copilot: 90 };

interface AgentQuotaPref {
  threshold: number;
  standby: boolean;
  manual: number | null;
  manualAt: string | null;
}

type QuotaPrefs = Record<string, Partial<AgentQuotaPref> | undefined>;

function loginKey(agent: AgentId, accountId: string | null = null): string {
  return accountId ? `${agent}:${accountId}` : agent;
}

function readPrefs(): QuotaPrefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as QuotaPrefs;
  } catch {
    return {};
  }
}

function writePrefs(prefs: QuotaPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function clockTime(d: Date): string {
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

function extractAccountLabel(row: BatonStatusAgent): string | null {
  if (!row.accountId) return null;
  const raw = row.label?.trim();
  if (!raw) return row.accountId;
  const prefix = /^\S+\s+(?:-|\u00b7)\s+/.exec(raw);
  if (prefix) return raw.slice(prefix[0].length).trim() || row.accountId;
  return raw === row.agent ? row.accountId : raw;
}

function inferServerStandby(row: BatonStatusAgent, fallback: boolean): boolean {
  if (typeof row.standby === "boolean") return row.standby;
  if (row.verdict.ok === false && /standby/i.test(row.verdict.reason ?? "")) return true;
  if (row.verdict.ok === true) return false;
  return fallback;
}

function quotaFromServerRow(
  row: BatonStatusAgent,
  rateLimits: RateLimitsResponse,
  prefs: QuotaPrefs,
  stamp: string,
): Quota {
  const accountId = row.accountId ?? null;
  const key = row.key ?? loginKey(row.agent, accountId);
  const p = prefs[key] ?? {};
  const threshold = typeof row.threshold === "number" ? row.threshold : (p.threshold ?? DEFAULT_THRESHOLDS[row.agent]);
  const standby = inferServerStandby(row, Boolean(p.standby));
  const accountLabel = extractAccountLabel(row);
  const expires = row.expires ?? (row.agent === "copilot" ? "2026-12-20" : null);

  // 1. Per-login measured 5h/7d windows reported by /api/baton/status
  if (typeof row.fiveHour === "number" || typeof row.sevenDay === "number") {
    return {
      key,
      agent: row.agent,
      accountId,
      accountLabel,
      five: typeof row.fiveHour === "number" ? Math.round(row.fiveHour) : null,
      week: typeof row.sevenDay === "number" ? Math.round(row.sevenDay) : null,
      threshold,
      standby,
      source: "measured",
      updatedAt: stamp,
      expires,
    };
  }

  // 2. Default-login fallback from /api/rate-limits (older server without fiveHour/sevenDay on status)
  if (accountId === null) {
    const rl = row.agent === "claude" ? rateLimits.claude : row.agent === "codex" ? rateLimits.codex : null;
    if (rl && (typeof rl.fiveHour?.usedPercentage === "number" || typeof rl.sevenDay?.usedPercentage === "number")) {
      return {
        key,
        agent: row.agent,
        accountId,
        accountLabel,
        five: typeof rl.fiveHour?.usedPercentage === "number" ? Math.round(rl.fiveHour.usedPercentage) : null,
        week: typeof rl.sevenDay?.usedPercentage === "number" ? Math.round(rl.sevenDay.usedPercentage) : null,
        threshold,
        standby,
        source: "measured",
        updatedAt: stamp,
        expires,
      };
    }
  }

  // 3. Measured single percent from server
  if (row.source === "measured" && row.usedPercent !== null) {
    return {
      key,
      agent: row.agent,
      accountId,
      accountLabel,
      five: Math.round(row.usedPercent),
      week: null,
      threshold,
      standby,
      source: "measured",
      updatedAt: stamp,
      expires,
    };
  }

  // 4. Manual value stored in baton-policy.json
  if (row.source === "manual" && row.usedPercent !== null) {
    return {
      key,
      agent: row.agent,
      accountId,
      accountLabel,
      five: Math.round(row.usedPercent),
      week: null,
      threshold,
      standby,
      source: "manual",
      updatedAt: stamp,
      expires,
    };
  }

  // 5. Local manual fallback (only when server does not report manualPercent === null explicitly)
  if (row.manualPercent === undefined && typeof p.manual === "number") {
    return {
      key,
      agent: row.agent,
      accountId,
      accountLabel,
      five: Math.round(p.manual),
      week: null,
      threshold,
      standby,
      source: "manual",
      updatedAt: p.manualAt ?? stamp,
      expires,
    };
  }

  // 6. Honest empty: no fabricated numbers
  return {
    key,
    agent: row.agent,
    accountId,
    accountLabel,
    five: null,
    week: null,
    threshold,
    standby,
    source: "none",
    updatedAt: null,
    expires,
  };
}

function accountOf(row: BatonStatusAgent): QuotaAccount | undefined {
  if (row.loginState === undefined && row.home === undefined) return undefined;
  const v = row.verdict;
  return {
    home: row.home ?? null,
    quotaLimited: Boolean(row.quotaLimited),
    loginState: row.loginState ?? "unknown",
    identity: (row as { identity?: { email?: string; plan?: string } | null }).identity ?? null,
    canLogout: row.canLogout === true,
    activeSessions: row.activeSessions ?? 0,
    loginPane: row.loginPane ?? null,
    manualPercent: row.manualPercent ?? null,
    fiveResetsAt_sec: row.fiveHourResetsAt_sec ?? null,
    weekResetsAt_sec: row.sevenDayResetsAt_sec ?? null,
    block: v.ok
      ? null
      : { code: v.code ?? row.blockCode ?? null, reason: v.reason ?? "", window: v.window, percent: v.percent, threshold: v.threshold, resetsAt_sec: v.resetsAt_sec },
  };
}

function buildLiveQuotas(
  rateLimits: RateLimitsResponse,
  batonStatus: BatonStatusResponse | null,
  prefs: QuotaPrefs,
  fetchedAt: Date,
): Quota[] {
  const stamp = clockTime(fetchedAt);
  if (batonStatus && batonStatus.agents.length > 0) {
    return batonStatus.agents.map((row) => {
      const q = quotaFromServerRow(row, rateLimits, prefs, stamp);
      const account = accountOf(row);
      return { ...q, resetAt: row.resetAt ?? null, resetSource: row.resetSource ?? null, last: row.lastReading ?? null, ...(account ? { account } : {}) };
    });
  }

  return AGENT_ORDER.map((agent) => {
    const p = prefs[agent] ?? {};
    const threshold = typeof p.threshold === "number" ? p.threshold : DEFAULT_THRESHOLDS[agent];
    const standby = Boolean(p.standby);
    const expires = agent === "copilot" ? "2026-12-20" : null;
    const rl = agent === "claude" ? rateLimits.claude : agent === "codex" ? rateLimits.codex : null;
    if (rl && (typeof rl.fiveHour?.usedPercentage === "number" || typeof rl.sevenDay?.usedPercentage === "number")) {
      return {
        key: agent,
        agent,
        accountId: null,
        accountLabel: null,
        five: typeof rl.fiveHour?.usedPercentage === "number" ? Math.round(rl.fiveHour.usedPercentage) : null,
        week: typeof rl.sevenDay?.usedPercentage === "number" ? Math.round(rl.sevenDay.usedPercentage) : null,
        threshold,
        standby,
        source: "measured",
        updatedAt: stamp,
        expires,
      };
    }
    if (typeof p.manual === "number") {
      return {
        key: agent,
        agent,
        accountId: null,
        accountLabel: null,
        five: Math.round(p.manual),
        week: null,
        threshold,
        standby,
        source: "manual",
        updatedAt: p.manualAt ?? stamp,
        expires,
      };
    }
    return {
      key: agent,
      agent,
      accountId: null,
      accountLabel: null,
      five: null,
      week: null,
      threshold,
      standby,
      source: "none",
      updatedAt: null,
      expires,
    };
  });
}

/** The short name of an account on a session ("Mặc định", "Acc B"), only when its agent has more
 *  than one login: with one there is nothing to tell apart. */
export function withAccountLabels(sessions: Session[], quotas: Quota[]): Session[] {
  return sessions.map((s) => {
    const rows = quotas.filter((q) => q.agent === s.agent);
    if (rows.length < 2) return s;
    const row = rows.find((q) => q.accountId === (s.accountId ?? null));
    return { ...s, accountLabel: row ? (row.accountLabel ?? "Mặc định") : (s.accountId ?? null) };
  });
}

export interface LiveContextValue {
  connection: DataConnection;
  sessions: Session[];
  archivedSessions: Session[];
  archivedCount: number;
  pinnedOrder: string[];
  autoArchiveIdleMinutes: number | null;
  quotas: Quota[];
  /** orchestrators' plans; null while unread or when reading failed (`plansError`) */
  plans: PlanRow[] | null;
  plansError: string | null;
  /** accounts added but not logged in yet (core with accounts) */
  pendingAccounts: PendingAccountRow[];
  /** account entries baton-policy.json has that the core left out */
  configErrors: string[];
  lastSyncedAt: string | null;
  policyError: string | null;
  refresh: (scope?: "sessions") => Promise<void>;
  loadArchived: () => Promise<void>;
  archiveSession: (id: string) => Promise<void>;
  unarchiveSession: (id: string) => Promise<void>;
  cleanupIdle: (action: "archive" | "close", minIdleSeconds?: number) => Promise<{ count: number; ids: string[] }>;
  closeArchived: () => Promise<void>;
  setSessionOrder: (order: string[]) => Promise<void>;
  setAutoArchiveMinutes: (minutes: number | null) => Promise<void>;
  setThreshold: (agent: AgentId, value: number, accountId?: string | null) => Promise<void>;
  setStandby: (agent: AgentId, value: boolean, accountId?: string | null) => Promise<void>;
  setAllStandby: (value: boolean) => Promise<void>;
  setManualUsage: (agent: AgentId, value: number | null, accountId?: string | null) => Promise<void>;
}

const LiveContext = createContext<LiveContextValue | null>(null);

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const demo = useDemo();
  const [prefs, setPrefs] = useState<QuotaPrefs>(readPrefs);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [demoStandbyOverrides, setDemoStandbyOverrides] = useState<Record<string, boolean>>({});
  const [demoPinnedOrder, setDemoPinnedOrder] = useState<string[]>([]);
  const [demoArchivedIds, setDemoArchivedIds] = useState<string[]>([]);
  const [demoAutoArchive, setDemoAutoArchive] = useState<number | null>(90);
  const [archivedSessions, setArchivedSessions] = useState<Session[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [fullOrder, setFullOrder] = useState<string[] | null>(null);
  const [liveState, setLiveState] = useState<{
    ok: boolean;
    error?: string;
    sessions: Session[];
    archivedCount: number;
    pinnedOrder: string[];
    rateLimits: RateLimitsResponse | null;
    batonStatus: BatonStatusResponse | null;
    plans: PlanRow[] | null;
    plansError: string | null;
    fetchedAt: Date | null;
  }>({
    ok: false,
    sessions: [],
    archivedCount: 0,
    pinnedOrder: [],
    rateLimits: null,
    batonStatus: null,
    plans: null,
    plansError: null,
    fetchedAt: null,
  });

  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setGraceOver(true), CONNECT_GRACE_MS);
    return () => window.clearTimeout(t);
  }, []);

  // Quota probes can wait on an agent. Never queue a terminal update behind one.
  const resources = useMemo(() => ({
    sessions: boardResource(["sessions", "chats"], async changed => {
      // Core invalidates both lists on a transfer. Commit the pair in one render
      // even when one response arrives late. Output-only updates still read just one.
      const [terminals, dialogs] = await Promise.allSettled([
        changed.has("sessions") ? fetchSessionSnapshot() : null,
        changed.has("chats") ? listChats() : null,
      ]);
      if (dialogs.status === "fulfilled" && dialogs.value) {
        setChats(dialogs.value.sessions.filter(c => c.state !== "closed"));
      }
      if (terminals.status === "fulfilled" && terminals.value) {
        const { order, ...snap } = terminals.value;
        setFullOrder(order);
        setLiveState(prev => ({ ...prev, ...snap, ok: true, error: undefined }));
      } else if (terminals.status === "rejected") {
        const err = terminals.reason;
        setLiveState(prev => ({
          ...prev,
          ok: false,
          error: err instanceof Error ? err.message : "không gọi được máy chủ",
        }));
        throw err;
      }
      if (dialogs.status === "rejected") throw dialogs.reason;
    }),
    quota: boardResource(["quota"], async () => {
      const snap = await fetchQuotaSnapshot();
      setLiveState(prev => ({ ...prev, ...snap }));
    }),
    plans: boardResource(["plans"], async () => {
      const snap = await fetchPlans();
      setLiveState(prev => ({ ...prev, ...snap }));
      if (snap.plansError) throw new Error(snap.plansError);
    }),
  }), []);

  useEffect(() => {
    if (demo) return;
    const off = Object.values(resources).map(resource => resource.subscribe());
    return () => off.forEach(stop => stop());
  }, [demo, resources]);

  const refresh = useCallback(async (scope?: "sessions") => {
    if (demo) return;
    const targets = scope === "sessions" ? [resources.sessions] : Object.values(resources);
    await Promise.all(targets.map(resource => resource.refresh()));
  }, [demo, resources]);

  const loadArchived = useCallback(async () => {
    if (demo || !liveState.ok) return;
    try {
      const rows = await fetchArchivedSessions();
      setArchivedSessions(rows);
    } catch {
      // ignore transient error
    }
  }, [demo, liveState.ok]);

  const archiveSession = useCallback(
    async (id: string) => {
      if (demo || !liveState.ok) {
        setDemoArchivedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
        setDemoPinnedOrder((prev) => prev.filter((x) => x !== id));
        return;
      }
      const link = chats.find(c => `chat:${c.id}` === id)?.terminalId;
      if (link) id = link;
      if (id.startsWith("chat:")) {
        setChats((prev) => prev.filter((c) => `chat:${c.id}` !== id));
        setFullOrder((prev) => prev && prev.filter((x) => x !== id));
        try {
          await closeChat(id.slice(5));
        } catch (err) {
          setPolicyError(err instanceof Error ? err.message : "Không lưu trữ được hộp thoại");
        }
        return;
      }
      setLiveState((prev) => ({
        ...prev,
        sessions: prev.sessions.filter((s) => s.uid !== id),
        pinnedOrder: prev.pinnedOrder.filter((x) => x !== id),
        archivedCount: prev.archivedCount + 1,
      }));
      try {
        await archiveSessionApi(id);
        await Promise.all([refresh(), loadArchived()]);
      } catch (err) {
        setPolicyError(err instanceof Error ? err.message : "Không lưu trữ được phiên");
        await refresh();
      }
    },
    [demo, liveState.ok, loadArchived, refresh, chats],
  );

  const unarchiveSession = useCallback(
    async (id: string) => {
      if (demo || !liveState.ok) {
        setDemoArchivedIds((prev) => prev.filter((x) => x !== id));
        return;
      }
      setArchivedSessions((prev) => prev.filter((s) => s.uid !== id));
      setLiveState((prev) => ({ ...prev, archivedCount: Math.max(0, prev.archivedCount - 1) }));
      try {
        await unarchiveSessionApi(id);
        await Promise.all([refresh(), loadArchived()]);
      } catch (err) {
        setPolicyError(err instanceof Error ? err.message : "Không khôi phục được phiên");
        await Promise.all([refresh(), loadArchived()]);
      }
    },
    [demo, liveState.ok, loadArchived, refresh],
  );

  const cleanupIdle = useCallback(
    async (action: "archive" | "close", minIdleSeconds = 0): Promise<{ count: number; ids: string[] }> => {
      if (demo || !liveState.ok) {
        const base = demo === "overview" ? overviewSessions : demoSessions;
        const idleIds = base.filter((s) => s.status === "idle" && !demoArchivedIds.includes(s.uid)).map((s) => s.uid);
        if (idleIds.length > 0) {
          setDemoArchivedIds((prev) => [...new Set([...prev, ...idleIds])]);
          setDemoPinnedOrder((prev) => prev.filter((x) => !idleIds.includes(x)));
        }
        return { count: idleIds.length, ids: idleIds };
      }
      try {
        const res = await cleanupIdleSessionsApi(action, minIdleSeconds);
        await Promise.all([refresh(), loadArchived()]);
        return { count: res.count, ids: res.ids };
      } catch (err) {
        setPolicyError(err instanceof Error ? err.message : "Không dọn được phiên đã xong");
        return { count: 0, ids: [] };
      }
    },
    [demo, demoArchivedIds, liveState.ok, loadArchived, refresh],
  );

  const closeArchived = useCallback(async () => {
    if (demo || !liveState.ok) {
      setDemoArchivedIds([]);
      return;
    }
    try {
      await closeArchivedSessionsApi();
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : "Không đóng được phiên lưu trữ");
    }
    await Promise.all([refresh(), loadArchived()]);
  }, [demo, liveState.ok, loadArchived, refresh]);

  const setSessionOrder = useCallback(
    async (order: string[]) => {
      if (demo || !liveState.ok) {
        setDemoPinnedOrder(order);
        return;
      }
      setFullOrder(order);
      setLiveState((prev) => ({ ...prev, pinnedOrder: order }));
      try {
        await putSessionOrderApi(order);
      } catch (err) {
        setPolicyError(err instanceof Error ? err.message : "Không lưu được thứ tự phiên");
        await refresh();
      }
    },
    [demo, liveState.ok, refresh],
  );

  const setAutoArchiveMinutes = useCallback(
    async (minutes: number | null) => {
      if (demo || !liveState.ok) {
        setDemoAutoArchive(minutes);
        return;
      }
      setLiveState((prev) =>
        prev.batonStatus ? { ...prev, batonStatus: { ...prev.batonStatus, autoArchiveIdleMinutes: minutes } } : prev,
      );
      try {
        setPolicyError(null);
        await putAutoArchiveMinutes(minutes);
        await Promise.all([refresh(), loadArchived()]);
      } catch (err) {
        setPolicyError(err instanceof Error ? err.message : "Không lưu được cấu hình tự lưu trữ");
        await refresh();
      }
    },
    [demo, liveState.ok, loadArchived, refresh],
  );

  const updatePrefs = useCallback((mutator: (curr: QuotaPrefs) => QuotaPrefs) => {
    setPrefs((curr) => {
      const next = mutator(curr);
      writePrefs(next);
      return next;
    });
  }, []);

  const patchLiveRow = useCallback((key: string, updater: (row: BatonStatusAgent) => BatonStatusAgent) => {
    setLiveState((prev) => {
      if (!prev.batonStatus) return prev;
      return {
        ...prev,
        batonStatus: {
          ...prev.batonStatus,
          agents: prev.batonStatus.agents.map((row) => ((row.key ?? loginKey(row.agent, row.accountId ?? null)) === key ? updater(row) : row)),
        },
      };
    });
  }, []);

  const setThreshold = useCallback(
    async (agent: AgentId, value: number, accountId: string | null = null) => {
      const key = loginKey(agent, accountId);
      const clamped = agent === "codex" ? Math.min(value, 80) : value;
      updatePrefs((curr) => ({ ...curr, [key]: { ...curr[key], threshold: clamped } }));
      if (!demo && liveState.ok) {
        patchLiveRow(key, (row) => ({ ...row, threshold: clamped }));
        try {
          setPolicyError(null);
          await putBatonPolicy({ agent, account: accountId, threshold: clamped });
          await refresh();
        } catch (err) {
          setPolicyError(err instanceof Error ? err.message : "Không lưu được ngưỡng vào baton-policy.json");
          await refresh();
        }
      }
    },
    [demo, liveState.ok, patchLiveRow, refresh, updatePrefs],
  );

  const setStandby = useCallback(
    async (agent: AgentId, value: boolean, accountId: string | null = null) => {
      const key = loginKey(agent, accountId);
      if (demo) {
        setDemoStandbyOverrides((prev) => ({ ...prev, [key]: value }));
        return;
      }
      updatePrefs((curr) => ({ ...curr, [key]: { ...curr[key], standby: value } }));
      if (liveState.ok) {
        patchLiveRow(key, (row) => ({ ...row, standby: value }));
        try {
          setPolicyError(null);
          await putBatonPolicy({ agent, account: accountId, standby: value });
          await refresh();
        } catch (err) {
          setPolicyError(err instanceof Error ? err.message : "Không lưu được Standby vào baton-policy.json");
          await refresh();
        }
      }
    },
    [demo, liveState.ok, patchLiveRow, refresh, updatePrefs],
  );

  const setAllStandby = useCallback(
    async (value: boolean) => {
      if (demo) {
        const list = demo === "multi-account" ? multiAccountQuotas : demo === "overview" ? overviewQuotas : demoQuotas;
        setDemoStandbyOverrides(Object.fromEntries(list.map((q) => [q.key, value])));
        return;
      }
      const keys =
        liveState.batonStatus && liveState.batonStatus.agents.length > 0
          ? liveState.batonStatus.agents.map((row) => row.key ?? loginKey(row.agent, row.accountId ?? null))
          : AGENT_ORDER;
      updatePrefs((curr) => {
        const next: QuotaPrefs = { ...curr };
        for (const k of keys) next[k] = { ...next[k], standby: value };
        return next;
      });
      if (liveState.ok) {
        setLiveState((prev) =>
          prev.batonStatus
            ? {
                ...prev,
                batonStatus: {
                  ...prev.batonStatus,
                  agents: prev.batonStatus.agents.map((row) => ({ ...row, standby: value })),
                },
              }
            : prev,
        );
        try {
          setPolicyError(null);
          await putAllStandby(value);
          await refresh();
        } catch (err) {
          setPolicyError(err instanceof Error ? err.message : "Không lưu được Standby chung vào baton-policy.json");
          await refresh();
        }
      }
    },
    [demo, liveState.batonStatus, liveState.ok, refresh, updatePrefs],
  );

  const setManualUsage = useCallback(
    async (agent: AgentId, value: number | null, accountId: string | null = null) => {
      const key = loginKey(agent, accountId);
      const now = clockTime(new Date());
      updatePrefs((curr) => ({ ...curr, [key]: { ...curr[key], manual: value, manualAt: value === null ? null : now } }));
      if (!demo && liveState.ok) {
        try {
          setPolicyError(null);
          await putManualUsage(agent, value, accountId);
          await refresh();
        } catch (err) {
          setPolicyError(err instanceof Error ? err.message : "Không lưu được số nhập tay vào baton-policy.json");
          await refresh();
        }
      }
    },
    [demo, liveState.ok, refresh, updatePrefs],
  );

  const value = useMemo<LiveContextValue>(() => {
    if (demo) {
      const rawDemoList =
        demo === "empty"
          ? []
          : demo === "overview"
            ? overviewSessions
            : demo === "quota"
              ? demoSessions.map((s) =>
                  s.agent === "claude" || s.agent === "codex"
                    ? { ...s, status: "quota" as const, quotaResetsAt_sec: Math.floor(Date.now() / 1000) + 1800 }
                    : s,
                )
              : demoSessions.map((s) => (demo === "needs-review" && s.agent === "claude" ? { ...s, status: "review" as const } : s));
      const archivedSet = new Set(demoArchivedIds);
      const demoList = rawDemoList.filter((s) => !archivedSet.has(s.uid));
      const demoArch = rawDemoList.filter((s) => archivedSet.has(s.uid)).map((s) => ({ ...s, archived: true }));
      const baseQs = demo === "multi-account" ? multiAccountQuotas : demo === "overview" ? overviewQuotas : demoQuotas;
      const demoQs = baseQs.map((q) => {
        const withQuota = demo === "quota" && q.agent === "codex" ? { ...q, five: 83, standby: true } : q;
        return q.key in demoStandbyOverrides ? { ...withQuota, standby: demoStandbyOverrides[q.key] } : withQuota;
      });
      return {
        connection: { kind: "demo", reason: "explicit" },
        pendingAccounts: [],
        configErrors: [],
        sessions: demoList,
        archivedSessions: demoArch,
        archivedCount: demoArch.length,
        pinnedOrder: demoPinnedOrder,
        autoArchiveIdleMinutes: demoAutoArchive,
        quotas: demoQs,
        plans: [],
        plansError: null,
        lastSyncedAt: null,
        policyError: null,
        refresh,
        loadArchived,
        archiveSession,
        unarchiveSession,
        cleanupIdle,
        closeArchived,
        setSessionOrder,
        setAutoArchiveMinutes,
        setThreshold,
        setStandby,
        setAllStandby,
        setManualUsage,
      };
    }

    if (!liveState.ok && !liveState.fetchedAt && !graceOver) {
      return {
        connection: { kind: "demo", reason: "connecting" },
        pendingAccounts: [],
        configErrors: [],
        sessions: [],
        archivedSessions: [],
        archivedCount: 0,
        pinnedOrder: [],
        autoArchiveIdleMinutes: null,
        quotas: [],
        plans: [],
        plansError: null,
        lastSyncedAt: null,
        policyError: null,
        refresh,
        loadArchived,
        archiveSession,
        unarchiveSession,
        cleanupIdle,
        closeArchived,
        setSessionOrder,
        setAutoArchiveMinutes,
        setThreshold,
        setStandby,
        setAllStandby,
        setManualUsage,
      };
    }

    if (!liveState.ok || !liveState.fetchedAt) {
      const archivedSet = new Set(demoArchivedIds);
      return {
        connection: { kind: "demo", reason: "offline", detail: liveState.error ?? "đang kết nối" },
        pendingAccounts: [],
        configErrors: [],
        sessions: demoSessions.filter((s) => !archivedSet.has(s.uid)),
        archivedSessions: demoSessions.filter((s) => archivedSet.has(s.uid)).map((s) => ({ ...s, archived: true })),
        archivedCount: demoArchivedIds.length,
        pinnedOrder: demoPinnedOrder,
        autoArchiveIdleMinutes: demoAutoArchive,
        quotas: demoQuotas,
        plans: [],
        plansError: null,
        lastSyncedAt: null,
        policyError,
        refresh,
        loadArchived,
        archiveSession,
        unarchiveSession,
        cleanupIdle,
        closeArchived,
        setSessionOrder,
        setAutoArchiveMinutes,
        setThreshold,
        setStandby,
        setAllStandby,
        setManualUsage,
      };
    }

    const rows = boardSessions(liveState.sessions, chats);
    const liveQuotas = liveState.rateLimits
      ? buildLiveQuotas(liveState.rateLimits, liveState.batonStatus, prefs, liveState.fetchedAt)
      : [];
    return {
      connection: { kind: "live" },
      sessions: withAccountLabels(rows, liveQuotas),
      archivedSessions: withAccountLabels(archivedSessions, liveQuotas),
      archivedCount: liveState.archivedCount,
      pinnedOrder: boardPins(fullOrder ?? liveState.pinnedOrder, rows),
      autoArchiveIdleMinutes: liveState.batonStatus?.autoArchiveIdleMinutes ?? null,
      plans: liveState.plans,
      plansError: liveState.plansError,
      quotas: liveQuotas,
      pendingAccounts: liveState.batonStatus?.pendingAccounts ?? [],
      configErrors: liveState.batonStatus?.configErrors ?? [],
      lastSyncedAt: clockTime(liveState.fetchedAt),
      policyError,
      refresh,
      loadArchived,
      archiveSession,
      unarchiveSession,
      cleanupIdle,
      closeArchived,
      setSessionOrder,
      setAutoArchiveMinutes,
      setThreshold,
      setStandby,
      setAllStandby,
      setManualUsage,
    };
  }, [
    archiveSession,
    archivedSessions,
    chats,
    fullOrder,
    cleanupIdle,
    closeArchived,
    demo,
    demoArchivedIds,
    demoAutoArchive,
    demoPinnedOrder,
    demoStandbyOverrides,
    graceOver,
    liveState,
    loadArchived,
    policyError,
    prefs,
    refresh,
    setAllStandby,
    setAutoArchiveMinutes,
    setManualUsage,
    setSessionOrder,
    setStandby,
    setThreshold,
    unarchiveSession,
  ]);

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveContextValue {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error("useLive must be used inside LiveProvider");
  return ctx;
}
