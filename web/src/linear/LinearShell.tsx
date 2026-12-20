import { detailPath } from "../lib/detailTabs";
import { useWorkspace } from "./useWorkspace";
import { QuotaBar, OverviewResets } from "./OverviewResets";
import { ReviewTabs } from "./ReviewTabs";
import { Glyph } from "./Glyph";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import type { AgentId, DisplayAgentId, Session } from "../fixtures/data";
import { fetchSessionHandoff } from "../lib/batonApi";
import { buildQuotaNotifications, pickHandoffTarget, quotaTabTitle, sessionAccountKey } from "../lib/quotaNotice";
import { useLive } from "../lib/liveStore";
import {
  readSortMode,
  sortSessions,
  writeSortMode,
  type SortMode,
} from "../lib/sessionOrder";
import { Logo, LOGO_SIZE } from "../components/ui";
import { ThemeToggle } from "./ThemeToggle";
import { NewVersionNotice } from "../components/NewVersionNotice";
import { NewSessionModal, type NewSessionPrefill } from "./NewSessionModal";
import { SessionContextMenu, type SessionMenuState } from "./SessionContextMenu";
import { sessionActionForKey } from "../lib/sessionMenu";
import { SidebarSessions } from "./SidebarSessions";
import { useConductor, type ConductorState } from "../lib/useConductor";
import "./linear.css";

const SIDEBAR_KEY = "baton:sidebar-open";
const QUOTA_NOTIFIED_KEY = "baton:quota-notified";

function readNotifiedKeys(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(QUOTA_NOTIFIED_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeNotifiedKeys(keys: string[]): void {
  try {
    localStorage.setItem(QUOTA_NOTIFIED_KEY, JSON.stringify(keys.slice(-40)));
  } catch {
    // ignore storage errors
  }
}

interface LinearShellContextValue {
  openNewSession: (agentOrPrefill?: AgentId | NewSessionPrefill) => void;
  handoffSession: (session: Pick<Session, "uid" | "agent" | "accountId" | "dir" | "rawCwd" | "summary">) => Promise<void>;
  conductor: ConductorState;
  workspace: ReturnType<typeof useWorkspace>;
  sortMode: SortMode;
  setSortMode: (mode: SortMode) => void;
  /** Right-click (or the context-menu key) on any session opens the shared session menu. */
  openSessionMenu: (e: React.MouseEvent, uid: string) => void;
  /** A / D on a focused session row or card. Returns true when the key was used. */
  sessionKey: (e: React.KeyboardEvent, uid: string) => boolean;
}

const LinearShellContext = createContext<LinearShellContextValue | null>(null);

export function useLinearShell(): LinearShellContextValue {
  const ctx = useContext(LinearShellContext);
  if (!ctx) {
    throw new Error("useLinearShell cần nằm trong LinearShell");
  }
  return ctx;
}

export function LinearShell() {
  const { sessions, archivedCount, pinnedOrder, quotas, connection, archiveSession } = useLive();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  // Let the browser own side buttons and Alt+arrows. Handling mousedown
  // also traverses history before Chromium handles the button release.

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null);
  const openSessionMenu = useCallback((e: React.MouseEvent, uid: string) => {
    e.preventDefault();
    e.stopPropagation();
    // The context-menu key fires at (0,0): anchor the menu to the element instead.
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fromKey = e.clientX === 0 && e.clientY === 0;
    setSessionMenu({ uid, x: fromKey ? r.left + 16 : e.clientX, y: fromKey ? r.bottom : e.clientY });
  }, []);
  const closeSessionMenu = useCallback(() => setSessionMenu(null), []);
  const sessionKey = useCallback(
    (e: React.KeyboardEvent, uid: string) => {
      const action = sessionActionForKey(e);
      if (!action || e.repeat) return false;
      e.preventDefault();
      e.stopPropagation();
      if (action === "archive") {
        if (pathname === `/session/${encodeURIComponent(uid)}`) navigate("/");
        void archiveSession(uid);
      } else {
        // D opens the menu with the close confirm showing; D again (or a click) closes.
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setSessionMenu({ uid, x: r.left + 16, y: r.bottom, armed: true });
      }
      return true;
    },
    [archiveSession, navigate, pathname],
  );
  const [newModalAgent, setNewModalAgent] = useState<AgentId>("claude");
  const [newModalPrefill, setNewModalPrefill] = useState<NewSessionPrefill | null>(null);
  const [sortMode, setSortModeState] = useState<SortMode>(readSortMode);

  const openNewSession = useCallback((agentOrPrefill: AgentId | NewSessionPrefill = "claude") => {
    if (typeof agentOrPrefill === "string") {
      setNewModalAgent(agentOrPrefill);
      setNewModalPrefill(null);
    } else {
      setNewModalAgent(agentOrPrefill.agent ?? "claude");
      setNewModalPrefill(agentOrPrefill);
    }
    setNewModalOpen(true);
  }, []);

  const handoffSession = useCallback(
    async (session: Pick<Session, "uid" | "agent" | "accountId" | "dir" | "rawCwd" | "summary">) => {
      const target = pickHandoffTarget(quotas, sessionAccountKey(session));
      let prefill: NewSessionPrefill = {
        agent: target.agent,
        account: target.account,
        cwd: session.rawCwd || undefined,
        title: session.summary ? `Tiếp: ${session.summary}` : "",
        prompt: `Tiếp tục việc đang dở từ phiên ${session.agent} (bị dừng vì hết quota):\n- Việc dở: ${session.summary}`,
      };
      if (connection.kind === "live") {
        try {
          const draft = await fetchSessionHandoff(session.uid);
          prefill = {
            agent: target.agent,
            account: target.account,
            cwd: draft.cwd || prefill.cwd,
            title: draft.title || prefill.title,
            prompt: draft.prompt || prefill.prompt,
          };
        } catch {
          // Fall back to summary-based draft when handoff endpoint is unavailable.
        }
      }
      openNewSession(prefill);
    },
    [connection.kind, openNewSession, quotas],
  );

  const setSortMode = useCallback((next: SortMode) => {
    setSortModeState(next);
    writeSortMode(next);
  }, []);

  const standbyOf = useCallback(
    (id: DisplayAgentId) => {
      const rows = quotas.filter((q) => q.agent === id);
      return rows.length > 0 && rows.every((q) => q.standby);
    },
    [quotas],
  );

  const orderedSessions = useMemo(
    () => sortSessions(sessions, { pinnedOrder, sortMode, standbyOf }),
    [sessions, pinnedOrder, sortMode, standbyOf],
  );
  const reviewCount = useMemo(() => sessions.filter((s) => s.status === "review").length, [sessions]);
  const quotaCount = useMemo(() => sessions.filter((s) => s.status === "quota").length, [sessions]);
  useEffect(() => {
    document.title = quotaTabTitle(quotaCount);
  }, [quotaCount]);

  useEffect(() => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const notes = buildQuotaNotifications(sessions, quotas);
    if (notes.length === 0) return;
    const sent = readNotifiedKeys();
    const sentSet = new Set(sent);
    let changed = false;
    for (const n of notes) {
      if (sentSet.has(n.windowKey)) continue;
      sentSet.add(n.windowKey);
      sent.push(n.windowKey);
      changed = true;
      try {
        const winNote = new Notification(n.title, { body: n.body, tag: n.windowKey });
        winNote.onclick = () => {
          window.focus();
          navigate("/");
          winNote.close();
        };
      } catch {
        // Ignore browser notification errors.
      }
    }
    if (changed) writeNotifiedKeys(sent);
  }, [navigate, quotas, sessions]);

  const isOn = (to: string) => {
    if (to === "/") return pathname === "/";
    if (to === "/session") return pathname === "/session" || pathname.startsWith("/session/");
    return pathname === to;
  };

  const [sidebarPreference, setSidebarPreference] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_KEY);
      return saved === "true" || saved === "false" ? saved === "true" : null;
    } catch { return null; }
  });
  const sidebarOpen = sidebarPreference ?? !isOn("/mockups");
  const rail = !sidebarOpen;
  const toggleLabel = rail ? "Mở thanh bên" : "Thu gọn thanh bên";
  function toggleSidebar() {
    setSidebarPreference(!sidebarOpen);
    try { localStorage.setItem(SIDEBAR_KEY, String(!sidebarOpen)); }
    catch { /* The toggle still works for this visit. */ }
  }

  const conductor = useConductor();

  const workspace = useWorkspace(orderedSessions, conductor);
  const shellCtx = { openNewSession, handoffSession, sortMode, setSortMode, conductor, openSessionMenu, sessionKey, workspace };

  return (
    <LinearShellContext.Provider value={shellCtx}>
      <div className={`ln-app ${isOn("/mockups") ? "on-mockups" : ""} ${pathname === "/" && new URLSearchParams(search).has("tree") ? "mobile-tree" : ""} ${isOn("/session") ? "on-session" : ""}`} data-testid="linear-shell" data-sidebar-rail={rail || undefined}>
        {/* Mobile Top Bar */}
        <header className="ln-mob-header">
          <Link to="/" className="ln-brand-link" aria-label="Baton, về trang chính">
            <Logo size={LOGO_SIZE} />
            <span className="ln-brand-name">Baton</span>
          </Link>
          <ThemeToggle />
          <button
            type="button"
            className="ln-btn primary sm"
            onClick={() => openNewSession()}
          >
            + Mở phiên
          </button>
        </header>

        {/* Desktop Unified Sidebar */}
        <aside className="ln-sidebar">
          <div className="ln-brand">
            <Link to="/" title={rail ? "Baton" : undefined} className="ln-brand-link" aria-label="Baton, về trang chính">
              <Logo size={LOGO_SIZE} />
              <span className="ln-brand-name">Baton</span>
            </Link>
            <ThemeToggle />
          </div>

          <nav className="ln-nav" aria-label="Điều hướng chính">
            <NavLink to="/" title={rail ? "Tổng quan" : undefined} data-counted={sessions.length > 0 || undefined} end className={() => `ln-nav-item ${isOn("/") ? "active" : ""}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
              <span>Tổng quan</span>
              <span className="ln-nav-badge">{sessions.length}</span>
            </NavLink>

            <NavLink
              title={rail ? "Chi tiết phiên" : undefined}
              to={orderedSessions[0] ? detailPath(orderedSessions[0].uid) : "/session"}
              className={() => `ln-nav-item ${(isOn("/session") || pathname.startsWith("/chat/")) ? "active" : ""}`}
            >
              <Glyph name="SquareTerminal" />
              <span>Chi tiết phiên</span>
            </NavLink>

            <NavLink to="/approvals" title={rail ? "Hộp duyệt lệnh" : undefined} data-counted={reviewCount > 0 || undefined} className={() => `ln-nav-item ${isOn("/approvals") ? "active" : ""}`}>
              <Glyph name="Inbox" />
              <span>Hộp duyệt lệnh</span>
              {reviewCount > 0 && <span className="ln-nav-badge warn">{reviewCount}</span>}
            </NavLink>

            <NavLink to="/mockups" title={rail ? "Duyệt mockup" : undefined} className={() => `ln-nav-item ${isOn("/mockups") ? "active" : ""}`}>
              <Glyph name="Images" />
              <span>Duyệt mockup</span>
            </NavLink>
          </nav>
          <SidebarSessions />
          <div className="orca-base">
            <button title={rail ? "Ngăn lưu trữ" : undefined} data-counted={archivedCount > 0 || undefined} onClick={() => navigate("/?archived=1")}>
              <Glyph name="Archive" /><span>Ngăn lưu trữ</span>
              <span className="ml-auto">{archivedCount}</span>
            </button>
            <div>
            <NavLink to="/history" title={rail ? "Lịch sử" : undefined} className={() => `ln-nav-item ${isOn("/history") ? "active" : ""}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              <span>Lịch sử</span>
            </NavLink>

            <NavLink to="/settings" title={rail ? "Cài đặt" : undefined} className={() => `ln-nav-item ${isOn("/settings") ? "active" : ""}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span>Cài đặt</span>
            </NavLink>
            <button type="button" className="ln-sidebar-toggle" title={toggleLabel} aria-label={toggleLabel}
              aria-expanded={sidebarOpen} onClick={toggleSidebar}>
              <Glyph name={rail ? "PanelRightOpen" : "PanelRightClose"} />
            </button>
            </div>
          </div>
        </aside>
        {/* Workspace Content */}
        <main className="ln-workspace">
          {(isOn("/mockups") || isOn("/approvals")) && <ReviewTabs />}
          <Outlet />
        </main>

        {/* Mobile Bottom Tab Bar */}
        <nav className="ln-mob-tabbar" aria-label="Điều hướng điện thoại">
          <NavLink to="/?tree=1" end className={() => `ln-mob-tab ${isOn("/") ? "active" : ""}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
            <span>Phiên</span>
          </NavLink>

          <NavLink
            to={orderedSessions[0] ? detailPath(orderedSessions[0].uid, "terminal") : "/session?tab=terminal"}
            className={() => `ln-mob-tab ${(isOn("/session") || pathname.startsWith("/chat/")) ? "active" : ""}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            <span>Terminal</span>
          </NavLink>

          <NavLink to="/approvals" className={() => `ln-mob-tab ${isOn("/approvals") || isOn("/mockups") ? "active" : ""}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            <span>Duyệt</span>
            {reviewCount > 0 && (
              <span
                className="ln-mono absolute top-1.5 rounded-full bg-[var(--k-warn)] px-1.5 text-[9.5px] font-bold text-[var(--k-on-black)]"
                style={{ right: "calc(50% - 20px)" }}
              >
                {reviewCount}
              </span>
            )}
          </NavLink>

          <NavLink to="/settings" className={() => `ln-mob-tab ${isOn("/settings") ? "active" : ""}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>Cài đặt</span>
          </NavLink>
        </nav>

        <QuotaBar />
        {!isOn("/") && <OverviewResets />}
        <NewVersionNotice />

        <SessionContextMenu state={sessionMenu} onDismiss={closeSessionMenu} />

        <NewSessionModal
          open={newModalOpen}
          initialAgent={newModalAgent}
          prefill={newModalPrefill}
          onClose={() => {
            setNewModalOpen(false);
            setNewModalPrefill(null);
          }}
        />
      </div>
    </LinearShellContext.Provider>
  );
}
