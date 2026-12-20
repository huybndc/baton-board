import { mailDraft } from "../lib/mailDraft";
import { ChangesPane } from "./ChangesPane";
import { SessionTabs } from "./SessionTabs";
import { QuoteScope, useQuoteInput } from "./SelectionQuote";
import { handoffLabel } from "../lib/handoff";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { afterExpand, atBottom } from "../lib/stickToBottom";
import { clearComposerStash, readComposerStash } from "../lib/appVersion";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { agents, CLAUDE_REVIEW_ANSI, type Session } from "../fixtures/data";
import { dropSwitchNotice, readSwitchNotice, type SwitchNotice } from "../lib/accounts";
import type { ApprovalOption } from "../lib/approvalMenu";
import { parseReplyChoice } from "../../../core/src/prompt";
import { isRunning, permissionChoices, questionKey } from "../lib/choice";
import {
  closeSession,
  fetchTerminalScreen,
  fetchTranscriptPage,
  sendTerminalReply,
  sendScreenOption,
  stripAnsi,
  type TranscriptRow,
  type TranscriptTurn,
  type TranscriptView,
} from "../lib/batonApi";
import { terminalSession } from "../lib/chatApi";
import { detailPath } from "../lib/detailTabs";
import { useLive } from "../lib/liveStore";
import { isConnecting } from "../lib/connection";
import { ConnectingSkeleton } from "./ConnectingSkeleton";
import { useAutoGrowTextarea } from "../lib/useAutoGrowTextarea";
import {
  filterSlashCommands,
  isPickerSlashCommand,
  shouldOpenSlashPalette,
  type SlashCommandItem,
} from "../lib/slashCommands";
import { useTerminalPrefs } from "../lib/terminalPrefs";
import { formatTokenCompact, hasDisplayableUsage } from "../lib/tokenUsage";
import { useSessionUsage } from "../lib/useSessionUsage";
import { useTerminalStream } from "../lib/useTerminalStream";
import { AnsiTerminal } from "../components/AnsiTerminal";
import { InteractiveTerminalBox } from "../components/InteractiveTerminalBox";
import { SlashPalette } from "../components/SlashPalette";
import { WorkSteps, ViewMode, MessageActions, SessionOptions } from "./Conversation";
import { Glyph } from "./Glyph";
import { AgentMark, Mascot, useDemo } from "../components/ui";
import { BACKGROUND_META, STATUS_META, statusMeta } from "../lib/sessionGroups";
import { CopyBtn, MessageBody } from "./MessageBody";
import { sessionLabel } from "../lib/sessionLabel";
import { AttachButton, ImageStrip, ImageViewerHost, useImages } from "./useImages";
import { ActivityBar, QuestionCard } from "./QuestionCard";

const NAV_KEYS = [
  { key: "Up", label: "↑ Up" },
  { key: "Down", label: "↓ Down" },
  { key: "Tab", label: "Tab" },
  { key: "Enter", label: "Enter" },
  { key: "Escape", label: "Esc" },
] as const;

const HISTORY_STEPS = [200, 600, 1500, 3000, 5000] as const;

const demoTranscript: TranscriptTurn[] = [
  {
    at: "2026-11-27T13:10:00Z",
    rows: [
      { kind: "user", text: "Kiểm tra lại thanh hạn mức nhiều tài khoản và tự xuống dòng terminal trên màn hình rộng." },
      { kind: "tool", call: true, text: "Read(src/linear/LinearZoom.tsx) - Bash(npm test)" },
      {
        kind: "assistant",
        text: "Đã bật `wrap={true}` cho khung terminal và giãn cao hết chiều cao khả dụng (`flex: 1; min-height: 0`).\n\n```ts\n<AnsiTerminal wrap raw={terminalAnsiRaw} />\n```",
      },
    ],
  },
];

function groupRows(rows: TranscriptRow[]): Array<{ kind: "msg"; row: TranscriptRow } | { kind: "tools"; rows: TranscriptRow[] }> {
  const out: Array<{ kind: "msg"; row: TranscriptRow } | { kind: "tools"; rows: TranscriptRow[] }> = [];
  let pending: TranscriptRow[] = [];
  const flush = () => {
    if (pending.length) {
      out.push({ kind: "tools", rows: pending });
      pending = [];
    }
  };
  for (const r of rows) {
    if (r.kind === "tool") pending.push(r);
    else {
      flush();
      out.push({ kind: "msg", row: r });
    }
  }
  flush();
  return out;
}

function clockTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

export function LinearZoom({ embedded }: { embedded?: string }) {
  const { id: routeId } = useParams<{ id?: string }>();
  const id = embedded ?? routeId;
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const demo = useDemo();
  const { connection, sessions, refresh, archiveSession } = useLive();
  const [termPrefs] = useTerminalPrefs();

  const row = id ? sessions.find(s => s.uid === id || s.terminalId === id) : sessions[0];
  const session = useMemo(() => row ? terminalSession(row) : null, [row]);
  const initialTab = embedded || searchParams.get("tab") === "terminal" || searchParams.get("mode") === "terminal" ? "terminal" : "chat";
  const viewMode = initialTab;
  const setViewMode = (tab: "chat" | "terminal") => {
    if (tab === "chat" && row?.terminalId) return navigate(detailPath(row.uid));
    stickRef.current = true;
    const params = new URLSearchParams(searchParams);
    params.delete("mode");
    params.set("tab", tab);
    setSearchParams(params);
  };
  // Text typed just before "Tải lại" on the new-version notice.
  const draftUid = id ?? sessions[0]?.uid;
  const restoreDraft = Boolean(draftUid && (id || connection.kind === "live" || connection.reason === "explicit"));
  const draft = useMemo(
    () => mailDraft(`detail:term:${draftUid ?? ""}`, restoreDraft ? readComposerStash(location.pathname) : ""),
    [draftUid, restoreDraft],
  );
  const { text: input } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const setInput = (value: string) => draft.edit(value);
  useEffect(() => {
    if (restoreDraft) clearComposerStash();
  }, [restoreDraft]);
  const img = useImages(`detail:term:${draftUid ?? ""}`);
  const [slashForceOpen, setSlashForceOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [pickerHint, setPickerHint] = useState(false);

  const [sending, setSending] = useState(false);
  const [sentKey, setSentKey] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [historyDepth, setHistoryDepth] = useState<number>(HISTORY_STEPS[0]);
  const [historyScreen, setHistoryScreen] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);

  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [transcriptStatus, setTranscriptStatus] = useState<TranscriptView["status"] | null>(null);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingChat, setLoadingChat] = useState(false);
  const [switchNotice, setSwitchNotice] = useState<SwitchNotice | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesCount, setChangesCount] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const stickRef = useRef(true);
  const loadedOlderRef = useRef(false);
  const sentTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useAutoGrowTextarea(inputRef, input, session?.uid);
  useQuoteInput(inputRef, setInput);
  const isLive = connection.kind === "live";

  // Live SSE terminal stream (~250ms) for crisp /model, /effort, arrow keys & live output
  const stream = useTerminalStream(session?.uid, {
    enabled: isLive && Boolean(session),
    ansi: true,
    history: viewMode === "terminal" ? historyDepth : 0,
  });

  const activeList = useMemo(() => (session ? [session] : []), [session]);
  const usageMap = useSessionUsage(activeList, isLive);
  const sessionUsage = session ? usageMap[session.uid] : null;

  useEffect(() => {
    if (!session?.uid) return;
    setSwitchNotice(readSwitchNotice(session.uid));
  }, [session?.uid]);

  const loadTranscript = useCallback(
    async (older?: string | null, opts?: { silent?: boolean }) => {
      if (!isLive || !session) return;
      if (!opts?.silent) setLoadingChat(true);
      try {
        const page = await fetchTranscriptPage(session.uid, session.rawCwd, older);
        const view = page.view;
        setTranscriptStatus(view.status);
        if (older) {
          loadedOlderRef.current = true;
          setOlderCursor(page.older);
          if (view.status === "ok") setTurns((prev) => [...view.turns, ...prev]);
        } else {
          loadedOlderRef.current = false;
          setOlderCursor(page.older);
          setTurns(view.status === "ok" ? view.turns : []);
        }
      } catch {
        if (!older && !opts?.silent) setTranscriptStatus("none");
      } finally {
        if (!opts?.silent) setLoadingChat(false);
      }
    },
    [isLive, session?.uid, session?.rawCwd],
  );

  const loadTerminalHistory = useCallback(
    async (depth: number, opts?: { silent?: boolean }) => {
      if (!isLive || !session) return;
      if (!opts?.silent) setLoadingHistory(true);
      try {
        const screen = await fetchTerminalScreen(session.uid, { ansi: true, history: depth });
        setHistoryScreen(screen);
      } catch {
        // fallback to snapshot
      } finally {
        if (!opts?.silent) setLoadingHistory(false);
      }
    },
    [isLive, session?.uid],
  );

  useEffect(() => {
    setTurns([]);
    setTranscriptStatus(null);
    setOlderCursor(null);
    setHistoryDepth(HISTORY_STEPS[0]);
    setHistoryScreen(null);
    setScrolledUp(false);
    setConfirmClose(false);
    setSlashForceOpen(false);
    setSlashDismissed(false);
    setSlashIndex(0);
    setPickerHint(false);
    setErr(null);
    loadedOlderRef.current = false;
    stickRef.current = true;
  }, [session?.uid]);

  // Fallback polling only when SSE stream is not connected
  useEffect(() => {
    if (!isLive || !session || viewMode !== "terminal") return;
    if (stream.connected) return;
    void loadTerminalHistory(historyDepth, { silent: historyScreen !== null });
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadTerminalHistory(historyDepth, { silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [isLive, session?.uid, viewMode, historyDepth, stream.connected, loadTerminalHistory]);

  useEffect(() => {
    if (!embedded && isLive && session) void loadTranscript(null);
  }, [isLive, session?.uid, loadTranscript]);

  useEffect(() => {
    if (!isLive || !session || viewMode !== "chat") return;
    const timer = window.setInterval(() => {
      if (!document.hidden && !loadedOlderRef.current) void loadTranscript(null, { silent: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isLive, session?.uid, viewMode, loadTranscript]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [viewMode, turns, session?.ansiScreen, historyScreen, stream.screen, transcriptStatus]);

  useEffect(() => {
    return () => {
      if (sentTimerRef.current) window.clearTimeout(sentTimerRef.current);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const flashSent = (label: string) => {
    setSentKey(label);
    if (sentTimerRef.current) window.clearTimeout(sentTimerRef.current);
    sentTimerRef.current = window.setTimeout(() => setSentKey(null), 1800);
  };

  const submitReply = async (
    payload: { text?: string; submit?: boolean; raw?: boolean; key?: string; keys?: string[] },
    label?: string,
  ) => {
    if (!isLive || !session) return;
    if (sending && payload.text) return; // Enter pressed twice while the first message is still going out
    if (payload.text !== undefined && payload.submit !== false && !payload.raw && img.shots.length > 0) {
      // Terminal input is one line: the agent reads each image from its path.
      const paths = img.shots.map((x) => x.path).filter(Boolean).join(" ");
      payload = { ...payload, text: `${payload.text} (ảnh đính kèm, đọc bằng đường dẫn: ${paths})`.trim() };
    }
    const sendsImages = img.shots.length > 0 && payload.text !== undefined;
    setSending(true);
    setErr(null);
    try {
      await sendTerminalReply(session.uid, payload);
      if (sendsImages) img.clear();
      if (payload.text) {
        setInput("");
        setSlashForceOpen(false);
        setSlashDismissed(false);
        if (payload.submit === false || isPickerSlashCommand(session.agent, payload.text)) {
          setPickerHint(true);
        }
      }
      if (payload.key === "Escape") {
        setPickerHint(false);
      }
      flashSent(label ?? payload.key ?? payload.keys?.join("→") ?? "Enter");
      stickRef.current = true;
      window.setTimeout(() => {
        void refresh();
        if (viewMode === "terminal" && !stream.connected) void loadTerminalHistory(historyDepth, { silent: true });
        else if (viewMode === "chat" && !loadedOlderRef.current) void loadTranscript(null, { silent: true });
      }, 280);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không gửi được tới phiên");
    } finally {
      setSending(false);
    }
  };

  const handlePickOption = async (raw: string, option: ApprovalOption) => {
    if (!isLive) {
      flashSent(`Mẫu: chọn mục ${option.number ?? option.optionIndex + 1}`);
      return;
    }
    if (!session || sending) return;
    setSending(true);
    setErr(null);
    try {
      await sendScreenOption(session.uid, raw, option.optionIndex, option.label);
      flashSent(`mục ${option.number ?? option.optionIndex + 1}`);
      void refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không gửi được tới phiên");
    } finally {
      setSending(false);
    }
  };

  const handleArchive = async () => {
    if (!session || archiving) return;
    setArchiving(true);
    setErr(null);
    try {
      await archiveSession(session.uid);
      navigate("/");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không lưu trữ được phiên");
    } finally {
      setArchiving(false);
    }
  };

  const handleClose = async () => {
    if (!isLive || !session || closing) return;
    setClosing(true);
    try {
      await closeSession(session.uid);
      navigate(row?.terminalId ? detailPath(row.uid) : "/", { replace: true });
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không đóng được phiên");
      setConfirmClose(false);
    } finally {
      setClosing(false);
    }
  };

  if (isConnecting(connection)) {
    return (
      <section className="ln-screen">
        <ConnectingSkeleton rows={2} />
      </section>
    );
  }

  if (isLive && !session) {
    return (
      <section className="ln-screen">
        <div className="ln-card flex flex-col items-start gap-3 p-6">
          <button type="button" className="ln-btn sm ghost" onClick={() => navigate("/")}>
            ← Về Tổng quan
          </button>
          <p className="m-0 text-sm text-[var(--k-mute)]">
            {id ? `Không tìm thấy phiên ${id} trên máy chủ Baton.` : "Hiện chưa có phiên nào đang mở."}
          </p>
        </div>
      </section>
    );
  }

  const activeSession: Session = session ?? {
    uid: "demo-1",
    agent: "claude",
    accountLabel: "Capped A",
    dir: "baton_old",
    status: demo === "running" ? "running" : "review",
    since: "vừa xong",
    summary: "Phiên mẫu",
    lines: [],
    ansiScreen: CLAUDE_REVIEW_ANSI,
  };

  // The live screen knows sooner and in more detail than the polled session list.
  const activity = isLive ? stream.activity : null;
  const st = activeSession.handedOffTo || activeSession.stalled || activeSession.status === "quota" || !activity
    ? statusMeta(activeSession)
    : isRunning(activity)
      ? STATUS_META.running
      : activity.kind === "waiting"
        ? { text: "Chờ bạn", cls: "warn" }
        : activity.kind === "error"
          ? STATUS_META.error
          : activity.kind === "background"
            ? BACKGROUND_META
            : STATUS_META.idle;
  const terminalAnsiRaw =
    (isLive ? stream.screen ?? historyScreen : null) ??
    activeSession.ansiScreen ??
    activeSession.screen ??
    activeSession.lines.join("\n");
  const terminalPlain = stripAnsi(terminalAnsiRaw);
  const screenRaw =
    (isLive ? stream.screen : null) ||
    activeSession.ansiScreen ||
    activeSession.screen ||
    activeSession.lines.join("\n");
  const menu = isLive && !stream.prompt && activeSession.status === "review" ? parseReplyChoice(screenRaw) : null;
  const box = isLive ? stream.prompt ?? (menu && permissionChoices(menu) ? menu : null) : null;
  const renderedTurns = isLive ? turns : demoTranscript;
  const screenFillsChat = isLive && Boolean(transcriptStatus) && transcriptStatus !== "ok";
  const hasInteractiveMenu = Boolean(stream.interactiveMenu || activeSession.interactiveMenu || pickerHint);
  const showInteractiveInChat =
    isLive && transcriptStatus === "ok" && (activeSession.status === "review" || hasInteractiveMenu) && Boolean(screenRaw);
  const canLoadMore = isLive && historyDepth < HISTORY_STEPS[HISTORY_STEPS.length - 1];

  const slashOpen = !slashDismissed && (slashForceOpen || shouldOpenSlashPalette(input));
  const slashItems = filterSlashCommands(activeSession.agent, input);
  const safeSlashIndex = slashItems.length > 0 ? Math.min(slashIndex, slashItems.length - 1) : 0;

  const runSlashItem = (item: SlashCommandItem) => {
    setSlashForceOpen(false);
    setSlashDismissed(false);
    if (!isLive) {
      setInput(item.cmd);
      flashSent(`Mẫu: ${item.cmd}`);
      return;
    }
    void submitReply({ text: item.cmd }, item.cmd);
  };

  const sendRawSlashToCli = () => {
    setSlashForceOpen(false);
    setSlashDismissed(true);
    setInput("");
    if (!isLive) {
      flashSent("Mẫu: gửi / sống");
      return;
    }
    void submitReply({ text: "/", submit: false, raw: true }, "/ sống");
  };

  const loadMore = () => {
    const next = HISTORY_STEPS.find((s) => s > historyDepth);
    if (!next) return;
    stickRef.current = false;
    setHistoryDepth(next);
    void loadTerminalHistory(next);
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = atBottom(el);
    stickRef.current = nearBottom;
    setScrolledUp(!nearBottom);
  };

  const activeLabel = sessionLabel(activeSession, agents[activeSession.agent].name);
  return (
    <QuoteScope><section className="ln-screen-full" data-testid="linear-zoom" style={{ position: "relative" }} {...img.dropZone}>
      {img.dragging && <div className="ch-drop"><div>Thả ảnh vào đây để gửi cho {agents[activeSession.agent].name}<small>PNG, JPEG, WebP, GIF - tối đa 10MB một ảnh</small></div></div>}
      {/* Header */}
      {!embedded && <header className="ln-zoom-head orca-head" data-agent={activeSession.agent}>
        <button type="button" className="ln-btn sm ghost ln-hide-mob" onClick={() => navigate("/")}>
          ← Tổng quan
        </button>
        <Mascot agent={activeSession.agent} status={activeSession.status} lead={activeSession.role === "head"} size={28} fallback={<AgentMark id={activeSession.agent} />} />
        <strong className="truncate" title={activeLabel.project}>{activeLabel.task}</strong>
        <span>{agents[activeSession.agent].name}</span>
        {activeSession.accountLabel && <span className="ln-hide-mob">{activeSession.accountLabel}</span>}
        <span className="ln-hide-mob">{st.text}{hasDisplayableUsage(sessionUsage) && " - " + formatTokenCompact(sessionUsage.total)}</span>
        <div className="ln-head-actions">
          <button
            type="button"
            className={`ln-btn sm${changesOpen ? " primary" : " ghost"}`}
            aria-pressed={changesOpen}
            onClick={() => setChangesOpen((v) => !v)}
            title="Xem tóm tắt Groq và chi tiết thay đổi git của phiên"
          >
            <Glyph name="FileDiff" />Thay đổi{changesCount > 0 && <span className="cp-count-pill">{changesCount}</span>}
          </button>
          {activeSession.status === "idle" && (
            <button
              type="button"
              disabled={archiving}
              onClick={() => void handleArchive()}
              title="Lưu trữ phiên đã xong (ẩn khỏi lưới chính, vẫn giữ tmux)"
              className="ln-btn sm ghost ln-hide-mob"
            >
              <Glyph name="Archive" />{archiving ? "Đang lưu…" : "Lưu trữ"}
            </button>
          )}
          {confirmClose ? (
            <div className="ln-hide-mob flex items-center gap-1">
              <button type="button" disabled={closing} className="ln-btn sm danger-solid" onClick={() => void handleClose()}>
                {closing ? "Đang đóng…" : "Xác nhận"}
              </button>
              <button type="button" className="ln-btn sm ghost" onClick={() => setConfirmClose(false)}>
                Huỷ
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!isLive || closing}
              onClick={() => setConfirmClose(true)}
              className="ln-btn sm ghost ln-hide-mob"
            >
              <Glyph name="X" />Đóng phiên
            </button>
          )}
        </div>
      </header>}

      {activeSession.handedOffTo && <div className="ln-handoff-banner" role="status">{handoffLabel(activeSession,sessions)}</div>}

      {!embedded && <div className="orca-tabs">
        <SessionTabs uid={row?.uid ?? activeSession.uid} mode={viewMode} />
        <ViewMode terminal={viewMode === "terminal"} change={v => setViewMode(v ? "terminal" : "chat")} />
      </div>}

      {switchNotice && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--k-line)] bg-[var(--k-warn)]/10 px-4 py-1.5 text-xs text-[var(--k-ink)]">
          <span>
            Đã tự chuyển sang <strong className="text-[var(--k-ink-hi)]">{switchNotice.used}</strong> (bỏ qua{" "}
            {switchNotice.skipped.map((x) => `${x.name}: ${x.why}`).join("; ")}).
          </span>
          <button
            type="button"
            className="ln-btn sm ghost ml-auto"
            onClick={() => {
              dropSwitchNotice(activeSession.uid);
              setSwitchNotice(null);
            }}
          >
            Đã hiểu
          </button>
        </div>
      )}

      {err && (
        <div role="alert" className="border-b border-[var(--k-bad)]/40 bg-[var(--k-bad)]/10 px-4 py-2 text-xs text-[var(--k-bad-ink)]">
          {err}
        </div>
      )}

      <div className="cp-workspace">
      <div className="cp-left">
      {/* Body: Chat OR Full-Height Wrapping Terminal */}
      {viewMode === "chat" ? (
        <div ref={scrollRef} onScroll={handleScroll} onClick={(e) => afterExpand(e, handleScroll)} className="orca-scroll">
          <div className={`orca-flow ${screenFillsChat ? "h-full" : ""}`}>
            {isLive && olderCursor && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={loadingChat}
                  className="ln-btn sm ghost"
                  onClick={() => {
                    stickRef.current = false;
                    void loadTranscript(olderCursor);
                  }}
                >
                  {loadingChat ? "Đang tải…" : "Tải các lượt cũ hơn"}
                </button>
              </div>
            )}

            {renderedTurns.map((turn, tIdx) => (
              <div key={tIdx} className="orca-turn" title={turn.at ? clockTime(turn.at) : undefined}>
                {groupRows(turn.rows).map((blk, bIdx, blocks) => {
                  if (blk.kind === "tools") {
                    const last = tIdx === renderedTurns.length - 1;
                    return <div key={bIdx} data-quote-source={activeSession.summary} data-quote-at={turn.at ?? undefined}>
                      <WorkSteps steps={blk.rows.map(r => r.text)} running={last && isRunning(activity) && bIdx === blocks.length - 1}
                        elapsed={last ? activity?.elapsedSec : null} />
                    </div>;
                  }
                  const { row } = blk;
                  const isUser = row.kind === "user";
                  return <div key={bIdx} className={isUser ? "orca-mine" : "orca-answer"}
                    data-quote-source={activeSession.summary} data-quote-at={turn.at ?? undefined}>
                    <MessageBody text={row.text} bold={!isUser} />
                    {!isUser && <MessageActions text={row.text} />}
                  </div>;
                })}
              </div>
            ))}
            {screenFillsChat && (
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <div
                  data-quote-source={activeSession.summary} data-testid="linear-chat-screen-pane"
                  className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[var(--k-line)]"
                  style={{ backgroundColor: "var(--term-bg)" }}
                >
                  <div className="flex shrink-0 items-center justify-between border-b border-[var(--k-line)] bg-[var(--k-card-deep)] px-3 py-1.5 text-xs text-[var(--k-mute)]">
                    <CopyBtn text={terminalPlain} label="Sao chép" />
                  </div>
                  <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3.5">
                    <AnsiTerminal
                      wrap
                      raw={screenRaw}
                      approvalHint={activeSession.status === "review" || hasInteractiveMenu}
                      disabled={sending}
                      onPickOption={handlePickOption}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="orca-result">
              {activity && !activeSession.stalled && activeSession.status !== "quota" ? <ActivityBar activity={activity} /> : <span>{activeSession.status === "idle" ? <><Glyph name="CircleCheck" />Đã xong lượt</> : st.text}</span>}
              {hasDisplayableUsage(sessionUsage) && <span>{sessionUsage.total.toLocaleString("vi-VN")} token</span>}
              <button type="button" onClick={() => setViewMode("terminal")}><Glyph name="SquareTerminal" />Mở toàn màn Terminal</button>
            </div>
            {/* Embedded interactive /model, /effort, or approval box via SSE stream */}
            {box && session && (
              <div className="qc-chat">
                <QuestionCard
                  who={agents[activeSession.agent].name}
                  key={`${session.uid}:${questionKey(box)}`}
                  sessionId={session.uid}
                  box={box}
                  tag={`${agents[activeSession.agent].name} đang hỏi${box.header ? ` - ${box.header}` : ""}`}
                  onSent={() => void refresh()}
                />
              </div>
            )}

            {showInteractiveInChat && !box && (
              <InteractiveTerminalBox
                mode={activeSession.status === "review" ? "review" : "picker"}
                raw={screenRaw}
                plainText={terminalPlain}
                disabled={sending}
                demoInteractive={!isLive}
                onPickOption={handlePickOption}
                onClosePicker={() => void submitReply({ key: "Escape" }, "Esc")}
              />
            )}
          </div>
        </div>
      ) : (
        /* TAB TERMINAL: FULL-SCREEN HEIGHT + WRAPPING (ZERO HORIZONTAL SCROLL) */
        <div className="flex min-h-0 flex-1 flex-col" style={{ backgroundColor: "var(--term-bg)" }}>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--k-line)] bg-[var(--k-card-deep)] px-3 py-1.5 text-xs text-[var(--k-mute)] md:px-4">
            <span className="ln-badge good">Tự xuống dòng</span>
            <span className="ln-badge ln-hide-mob">
              ANSI 24-bit - {termPrefs.fontSize}px - {termPrefs.mouseApproval ? "Chuột bật" : "Chỉ xem"}
            </span>
            <span className="ln-mono ln-hide-mob text-[11px]">Lịch sử {historyDepth} dòng</span>
            <div className="ml-auto flex items-center gap-1.5">
              {copiedNotice && <span className="text-xs font-semibold text-[var(--k-good)]">Đã chép</span>}
              {canLoadMore && (
                <button type="button" disabled={loadingHistory} className="ln-btn sm ghost ln-hide-mob" onClick={loadMore}>
                  {loadingHistory ? "Đang tải…" : "Tải thêm lịch sử"}
                </button>
              )}
              {scrolledUp && (
                <button
                  type="button"
                  className="ln-btn sm ghost"
                  onClick={() => {
                    stickRef.current = true;
                    setScrolledUp(false);
                    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                  }}
                >
                  ↓ Về cuối
                </button>
              )}
              <CopyBtn text={terminalPlain} label="Sao chép" />
            </div>
          </div>

          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-quote-source={activeSession.summary} data-testid="linear-terminal-full"
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3 md:px-5 md:py-4"
          >
            <AnsiTerminal
              wrap
              raw={terminalAnsiRaw}
              approvalHint={activeSession.status === "review" || hasInteractiveMenu}
              disabled={sending}
              demoInteractive={!isLive}
              onPickOption={handlePickOption}
              onCopiedSelection={() => {
                setCopiedNotice(true);
                if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
                copiedTimerRef.current = window.setTimeout(() => setCopiedNotice(false), 1400);
              }}
            />
          </div>
        </div>
      )}

      {/* Sticky Bottom Composer with SlashPalette & SSE /model status */}
      <form
        className="ln-composer"
        onSubmit={(e) => {
          e.preventDefault();
          const clean = input.trim();
          if (slashOpen && slashItems[safeSlashIndex] && clean === "/") {
            runSlashItem(slashItems[safeSlashIndex]);
            return;
          }
          if (!isLive) return;
          if (clean || img.shots.length > 0) void submitReply({ text: clean });
          else if (viewMode === "terminal" || hasInteractiveMenu) void submitReply({ key: "Enter" });
        }}
      >
        <div className="relative flex flex-col gap-2" data-slot="composer-slash">
          {activity && viewMode === "terminal" && (
            <ActivityBar activity={activity} waitingHint={box ? "Chọn một mục trong thẻ câu hỏi phía trên" : "Trả lời trong khung hỏi phía trên"} />
          )}
          {slashOpen && (
            <SlashPalette
              agent={activeSession.agent}
              items={slashItems}
              activeIndex={safeSlashIndex}
              disabled={sending}
              onHover={setSlashIndex}
              onSelect={runSlashItem}
              onSendRawSlash={sendRawSlashToCli}
            />
          )}

          {viewMode === "terminal" && <div className="ln-key-bar" role="group" aria-label="Phím điều hướng terminal">
            {NAV_KEYS.map((k) => (
              <button
                key={k.key}
                data-key={k.key}
                type="button"
                disabled={sending || !isLive}
                onClick={() => void submitReply({ key: k.key })}
                className="ln-key-btn"
              >
                {k.label}
              </button>
            ))}
            <button
              type="button"
              disabled={sending || !isLive}
              onClick={() => void submitReply({ key: "Ctrl+C" })}
              className="ln-key-btn"
              data-key="Ctrl+C"
              style={{ color: "var(--k-bad-ink-3)", borderColor: "rgb(var(--k-bad-rgb)_/_0.45)" }}
            >
              Ctrl+C
            </button>
            <div className="ml-auto flex items-center gap-2">
              {sentKey && <span className="ln-mono text-[11px] text-[var(--k-good)]">Đã gửi {sentKey}</span>}
              {isLive && (
                <span
                  className="ln-hide-mob inline-flex items-center gap-1.5 text-[11px]"
                  style={{ color: hasInteractiveMenu ? "var(--k-info)" : stream.connected ? "var(--k-good)" : "var(--k-mute)" }}
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ background: hasInteractiveMenu ? "var(--k-info)" : stream.connected ? "var(--k-good)" : "var(--k-mute-2)" }}
                    aria-hidden="true"
                  />
                  {hasInteractiveMenu
                    ? "Bàn phím điều khiển menu CLI (↑/↓/Enter/Esc)"
                    : stream.connected
                      ? "Trực tiếp ~250ms"
                      : "Đồng bộ nền"}
                </span>
              )}
            </div>
          </div>}
          <div className="orca-entry">
            <ImageStrip img={img} />
            <textarea
              ref={inputRef}
              data-quote-input
              data-composer
              rows={1}
              value={input}
              onChange={(e) => {
                const next = e.target.value;
                setInput(next);
                setSlashDismissed(false);
                if (!next.startsWith("/")) setSlashForceOpen(false);
                setSlashIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (slashOpen) {
                  if (e.key === "ArrowDown" && slashItems.length > 0) {
                    e.preventDefault();
                    setSlashIndex((i) => (i + 1) % slashItems.length);
                    return;
                  }
                  if (e.key === "ArrowUp" && slashItems.length > 0) {
                    e.preventDefault();
                    setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
                    return;
                  }
                  if (e.key === "Tab" && slashItems[safeSlashIndex]) {
                    e.preventDefault();
                    const picked = slashItems[safeSlashIndex];
                    setInput(picked.argsHint ? `${picked.cmd} ` : picked.cmd);
                    setSlashForceOpen(false);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setSlashDismissed(true);
                    setSlashForceOpen(false);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    const exact = slashItems.find((x) => x.cmd === input.trim().toLowerCase());
                    if (exact) {
                      runSlashItem(exact);
                    } else if (slashItems[safeSlashIndex]) {
                      runSlashItem(slashItems[safeSlashIndex]);
                    } else if (isLive && input.trim()) {
                      void submitReply({ text: input.trim() });
                    }
                    return;
                  }
                }

                if (!input && isLive && (hasInteractiveMenu || activeSession.status === "review" || viewMode === "terminal")) {
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    void submitReply({ key: "Up" });
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    void submitReply({ key: "Down" });
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    void submitReply({ key: "Escape" });
                    return;
                  }
                }

                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  const clean = input.trim();
                  if (!isLive) return;
                  if (clean || img.shots.length > 0) void submitReply({ text: clean });
                  else if (viewMode === "terminal" || hasInteractiveMenu) void submitReply({ key: "Enter" });
                }
              }}
              aria-label="Nhắn phiên này"
              placeholder={hasInteractiveMenu ? "Chọn trong Terminal hoặc gõ lệnh mới…" : `Nhắn cho ${agents[activeSession.agent].name} hoặc gõ / để chọn lệnh…`}
            />
            <div className="orca-controls">
              <AttachButton img={img} />
            <button
              type="button"
              disabled={sending || (!!input && !input.startsWith("/"))}
              onClick={() => {
                setSlashDismissed(false);
                if (slashOpen) {
                  setSlashForceOpen(false);
                  if (input === "/") setInput("");
                } else {
                  setSlashForceOpen(true);
                  setSlashIndex(0);
                  if (!input.startsWith("/")) setInput("/");
                  inputRef.current?.focus();
                }
              }}
              title="Mở bảng lệnh nhanh (/model, /compact, /clear…)"
              aria-label="Lệnh nhanh" aria-expanded={slashOpen}>
              <Glyph name="Slash" />
            </button>
              <SessionOptions session={activeSession} disabled={sending || !isLive || !!input || !!img.shots.length}
                command={cmd => { setViewMode("terminal"); void submitReply({ text: cmd }, cmd); }} />
              <button type="submit" aria-label="Gửi" disabled={sending || !isLive || !!img.uploading || (!input.trim() && !img.shots.length)} className="orca-send"><Glyph name="ArrowUp" /></button>
            </div>
          </div>
        </div>
      </form>
      </div>
      {!embedded && <ChangesPane
        sessionId={activeSession.uid}
        open={changesOpen}
        onClose={() => setChangesOpen(false)}
        onCountChange={setChangesCount}
        refreshKey={`${activeSession.status}:${turns.length}`}
      />}
      </div>
      <ImageViewerHost img={img} />
    </section></QuoteScope>
  );
}
