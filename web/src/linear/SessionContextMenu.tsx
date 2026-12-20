import { headIds, inside } from "../lib/mindMap";
import { openedFor } from "../lib/sessionGroups";
import { useSessionUsage } from "../lib/useSessionUsage";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { detailPath } from "../lib/detailTabs";
import { closeSession } from "../lib/batonApi";
import { useLive } from "../lib/liveStore";
import { DEFAULT_MAX_PINS, pinRankOf, togglePin } from "../lib/sessionOrder";
import { clampMenuPosition, sessionActionForKey, sessionMenuItems, type SessionMenuAction } from "../lib/sessionMenu";

export interface SessionMenuState {
  uid: string;
  x: number;
  y: number;
  /** Opened by pressing D on a focused session: the close confirm is already showing. */
  armed?: boolean;
}

/** Right-click menu for one session: open, pin, archive, close (close needs a second click). */
export function SessionContextMenu({ state, onDismiss }: { state: SessionMenuState | null; onDismiss: () => void }) {
  const { sessions, pinnedOrder, setSessionOrder, archiveSession, refresh, connection } = useLive();
  const navigate = useNavigate();
  const location = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const session = state ? sessions.find((s) => s.uid === state.uid) : undefined;

  useEffect(() => {
    setArmed(!!state?.armed);
    setBusy(false);
  }, [state?.uid, state?.x, state?.y, state?.armed]);

  useLayoutEffect(() => {
    if (!state || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos(clampMenuPosition(state.x, state.y, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [state]);

  // Focus only once visible (a hidden element cannot take focus); armed → focus the close item.
  useEffect(() => {
    if (!pos || !ref.current) return;
    const items = ref.current.querySelectorAll<HTMLButtonElement>("button");
    (state?.armed ? items[items.length - 1] : items[0])?.focus();
  }, [pos, state?.armed]);

  const runRef = useRef<(a: SessionMenuAction) => Promise<void>>(async () => {});

  useEffect(() => {
    if (!state) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
      const action = sessionActionForKey(e);
      if (action) {
        // Capture phase: the menu owns A/D while open, even if focus is still on the row.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void runRef.current(action);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
        next?.focus();
      }
    };
    const onScroll = () => onDismiss();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("blur", onScroll);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("blur", onScroll);
    };
  }, [state, onDismiss]);

  const run = useCallback(
    async (action: SessionMenuAction) => {
      if (!session) return;
      const uid = session.uid;
      const viewingTerminal = session.terminalId && location.pathname === `/session/${encodeURIComponent(session.terminalId)}`;
      const viewing = viewingTerminal || location.pathname === `/session/${encodeURIComponent(uid)}` ||
        (uid.startsWith("chat:") && location.pathname === `/chat/${encodeURIComponent(uid.slice(5))}`);
      if (action === "open") {
        onDismiss();
        navigate(`/session/${encodeURIComponent(uid)}`);
      } else if (action === "pin") {
        onDismiss();
        await setSessionOrder(togglePin(uid, pinnedOrder, DEFAULT_MAX_PINS));
      } else if (action === "archive") {
        onDismiss();
        if (viewing) navigate("/");
        await archiveSession(uid);
      } else if (action === "close") {
        if (!armed) return setArmed(true);
        setBusy(true);
        try {
          await closeSession(session.terminalId ?? uid);
          if (viewingTerminal) {
            navigate(detailPath(uid), { replace: true });
          } else if (viewing && !session.terminalId) navigate("/");
          await refresh();
        } finally {
          setBusy(false);
          onDismiss();
        }
      }
    },
    [session, location.pathname, onDismiss, navigate, setSessionOrder, pinnedOrder, archiveSession, armed, refresh],
  );

  runRef.current = run;

  const usage = useSessionUsage(session ? [session] : [], !!session && connection.kind === "live");
  if (!state || !session) return null;
  const parent = headIds(sessions, []).find(id => inside(session, id, sessions));
  const tokens = usage[session.uid]?.total;
  const lastLine = session.lines.at(-1) || session.lastMessage?.text || "—";
  const live = connection.kind === "live";
  const items = sessionMenuItems({ pinRank: pinRankOf(session.uid, pinnedOrder), closeArmed: armed });

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`Thao tác phiên ${session.dir}`}
      className="ln-ctx-menu"
      style={{ left: pos?.left ?? state.x, top: pos?.top ?? state.y, visibility: pos ? "visible" : "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ln-ctx-head ln-mono" title={session.dir}>
        <b>{session.summary}</b>
        <p>Đã mở {openedFor(session.createdAt_ms)}</p>
        <p>Token {tokens == null ? "—" : tokens.toLocaleString("vi-VN")}</p>
        <p className="line-clamp-2" title={lastLine}>Dòng cuối - {lastLine}</p>
      </div>
      {parent && <button role="menuitem" className="ln-ctx-item" onClick={() => {
        onDismiss();
        navigate("/?" + new URLSearchParams({ head: parent, preview: session.uid }));
      }}>Xem nhanh</button>}
      {items.map((it) => {
        const disabled = busy || (!live && it.action === "close");
        return (
          <button
            key={it.action}
            type="button"
            role="menuitem"
            disabled={disabled}
            title={it.title}
            className={`ln-ctx-item ${it.danger ? "danger" : ""} ${it.danger && armed ? "armed" : ""}`}
            onClick={() => void run(it.action)}
          >
            <span>{busy && it.action === "close" ? "Đang đóng…" : it.label}</span>
            {it.hint && <kbd className="ln-ctx-hint">{it.hint}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
