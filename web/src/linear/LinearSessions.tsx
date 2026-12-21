import { useCallback, useEffect, useMemo, useState } from "react";
import { isConnecting } from "../lib/connection";
import { ConnectingSkeleton } from "./ConnectingSkeleton";
import { usePersistedChoice } from "../lib/usePersistedChoice";
import { useNavigate, useSearchParams } from "react-router-dom";
import { agents, type Session } from "../fixtures/data";
import { fullName } from "../lib/accounts";
import { closeSession, fetchExternalHeads, focusExternalHeadWindow, type ExternalHeadInfo } from "../lib/batonApi";
import { useLive } from "../lib/liveStore";
import { sessionId } from "../lib/opener";
import { sessionLabel } from "../lib/sessionLabel";
import { detailPath } from "../lib/detailTabs";
import { NameGroupModal, type NameTarget } from "./NameGroupModal";
import { formatQuotaBannerReset, overQuotaDismissKey, overQuotaInfo, sessionAccountDisplay } from "../lib/quotaNotice";
import {
  DEFAULT_MAX_PINS,
  SORT_MODE_LABELS,
  pinRankOf,
  reorderOnDrop,
  togglePin,
  type SortMode,
} from "../lib/sessionOrder";
import { SessionList } from "./SessionList";
import { useSessionUsage } from "../lib/useSessionUsage";
import { ArchivedSessionsDrawer } from "../components/ArchivedSessionsDrawer";
import { SessionCleanupMenu } from "../components/SessionCleanupMenu";
import { Dot, Mascot } from "../components/ui";
import { useLinearShell } from "./LinearShell";
import { measuredQuotas } from "../lib/quickQuota";
import { openedFor, statusMeta, groupSessions, orchestratorIds, type Group } from "../lib/sessionGroups";
import { ReportPanel } from "./ReportPanel";
import { ReportStrip } from "./ReportStrip";
import { mailDraft } from "../lib/mailDraft";
import { appendQuote } from "../lib/selectionQuote";
import { OverviewResets } from "./OverviewResets";

import type { MailReturn } from "./MailboxTabs";
import { Glyph } from "./Glyph";
import { HeadMailbox } from "./HeadMailbox";

import { useHeadConversation } from "../lib/useHeadConversation";
import { headMascot, postBox } from "../lib/mailbox";
import { WorkComposer } from "./GiveWorkModal";
import { overviewRows, sidebarProject } from "../lib/mindMap";
import "./overview.css";

type FilterMode = "all" | "attn" | "running" | "quota" | "idle";
export function LinearSessions() {
  const {
    connection,
    sessions,
    archivedSessions,
    archivedCount,
    pinnedOrder,
    plans,
    plansError,
    autoArchiveIdleMinutes,
    quotas: allQuotas,
    refresh,
    loadArchived,
    archiveSession,
    unarchiveSession,
    cleanupIdle,
    closeArchived,
    setSessionOrder,
    setAutoArchiveMinutes,
    setAllStandby,
  } = useLive();
  const { openNewSession, handoffSession, sortMode, setSortMode, openSessionMenu, sessionKey, conductor, workspace } = useLinearShell();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [, rememberFolder] = usePersistedChoice<string>("sessions.folder", null, "all");
  const [returnPoint, setReturnPoint] = useState<MailReturn | undefined>(() => window.history.state?.mailbox);

  const [replyRequest, setReplyRequest] = useState<{owner:string; title:string; seq:number}>();
  const [reportFocus, setReportFocus] = useState(0);
  const select = useCallback((id: string, report?: string) => {
    setReturnPoint(undefined);
    if (window.history.state?.mailbox) {
      const { mailbox: _previous, ...entry } = window.history.state;
      window.history.replaceState(entry, "");
    }
    rememberFolder(id);
    const next = new URLSearchParams(window.location.search);
    next.delete("mockup");
    next.delete("preview");
    next.set("head", id);
    if (report) next.set("report", report); else next.delete("report");
    setReportFocus(v => v + 1);
    setSearchParams(next);
  }, [rememberFolder, setSearchParams]);
  const [naming, setNaming] = useState<NameTarget | null>(null);
  const [filter, setFilter] = usePersistedChoice<FilterMode>(
    "sessions.filter",
    ["all", "attn", "running", "quota", "idle"],
    "all",
  );
  const [query, setQuery] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(() => searchParams.get("archived") === "1");
  const [dragUid, setDragUid] = useState<string | null>(null);
  const [dropUid, setDropUid] = useState<string | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );

  useEffect(() => {
    if (searchParams.get("archived") === "1") {
      setArchivedOpen(true);
      void loadArchived();
      const next = new URLSearchParams(searchParams);
      next.delete("archived");
      next.set("head", "all");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, loadArchived]);

  const quotas = useMemo(() => measuredQuotas(allQuotas), [allQuotas]);

  useEffect(() => {
    if (connection.kind === "live") void loadArchived();
  }, [connection.kind, loadArchived]);

  const { sorted, allSessions, boxes, mailError, reload, recordSent, reports, historyReports,
    heads, selectedHead, selected, retiredIds, loose } = workspace;
  const conversation = useHeadConversation(selectedHead, boxes[selected], connection.kind === "live", true);
  const ready = reports.flatMap(g => g.boards);
  const [showReports, setShowReports] = useState(false);
  useEffect(() => { setShowReports(false); }, [searchParams]);
  const report = searchParams.get("report");
  const reportsOpen = showReports || !!report;
  const listed = selected === "loose" ? loose : sorted;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return listed.filter((s) => {
      if (filter === "attn" && s.status !== "review" && s.status !== "error") return false;
      if (filter === "running" && s.status !== "running") return false;
      if (filter === "quota" && s.status !== "quota") return false;
      if (filter === "idle" && s.status !== "idle") return false;
      if (q) {
        const hay = `${sidebarProject(s)} ${s.dir} ${s.summary} ${agents[s.agent].name} ${s.accountLabel ?? ""} ${s.lines.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [listed, filter, query]);

  const onRetire = async (planId: string, brain: Session | null) => {
    if (brain) await closeSession(brain.uid);
    await postBox(planId, "retire", {});
    select("all"); reload();
    await refresh();
  };
  // every open session under the group is renamed, whatever the filter shows
  const nameHead = (headId: string, title: string) => {
    const members = sessions.filter((s) => s.openedBy?.sessionId === headId);
    const h = heads.find(x => x.id === headId);
    if (h) setNaming({ title: boxes[headId]?.name ?? title, previous: members[0]?.openedBy ?? { agent: h.brain?.agent ?? "Huy", sessionId: headId }, members, headId, mascot: headMascot(h, sessions, boxes[headId]) });
  };
  const nameGroup = (g: Group) => {
    if (g.planable) return nameHead(g.key, g.title);
    const members = sessions.filter((s) => (g.key === "unknown" ? !s.openedBy && g.sessions.some((x) => x.uid === s.uid) : s.openedBy && !s.openedBy.sessionId && `agent:${s.openedBy.agent}` === g.key));
    if (members.length > 0) setNaming({ title: g.key === "unknown" ? "" : g.title, previous: g.key === "unknown" ? null : (members[0].openedBy ?? null), members });
  };
  const usageById = useSessionUsage(selected === "loose" ? filtered : [], connection.kind === "live");
  const rows = overviewRows(filtered, sorted, selected === "loose" ? [] : heads);
  const [extHeads, setExtHeads] = useState<Record<string, ExternalHeadInfo>>({});
  const [focusNotes, setFocusNotes] = useState<Record<string, string>>({});
  const hasExternalHead = rows.some((r) => !r.session && r.kind === "head");

  useEffect(() => {
    if (connection.kind !== "live" || !hasExternalHead) {
      setExtHeads({});
      return;
    }
    let alive = true;
    const load = () => {
      void fetchExternalHeads().then((heads) => {
        if (alive) setExtHeads(heads);
      });
    };
    load();
    const timer = window.setInterval(load, 6000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [connection.kind, hasExternalHead]);

  const openExternalWindow = useCallback(async (id: string, info: ExternalHeadInfo, title: string) => {
    const res = await focusExternalHeadWindow({ agent: info.agent, profileName: info.profileName, title });
    if (!res.ok) {
      setFocusNotes((prev) => ({ ...prev, [id]: res.reason || "Cửa sổ đang đóng" }));
      window.setTimeout(() => {
        setFocusNotes((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 3500);
    }
  }, []);
  const visibleIds = rows.flatMap(row => row.session ? [row.session.uid] : []);
  const reviewCount = sorted.filter((s) => s.status === "review").length;
  const quotaSessions = useMemo(() => sorted.filter((s) => s.status === "quota"), [sorted]);
  const quotaCount = quotaSessions.length;
  const idleCount = sorted.filter((s) => s.status === "idle").length;

  const quotaAccountNames = useMemo(() => {
    const names = quotaSessions.map((s) => sessionAccountDisplay(s, allQuotas));
    return [...new Set(names)].join(", ");
  }, [quotaSessions, allQuotas]);
  const quotaResetSec = useMemo(
    () => quotaSessions.map((s) => s.quotaResetsAt_sec).find((v): v is number => typeof v === "number" && v > 0) ?? null,
    [quotaSessions],
  );
  const quotaResetBanner = formatQuotaBannerReset(quotaResetSec);

  const overQuotas = quotas.filter((q) => {
    const peak = q.five !== null || q.week !== null ? Math.max(q.five ?? 0, q.week ?? 0) : null;
    return peak !== null && peak >= q.threshold;
  });
  const primaryOver = overQuotas[0] ?? null;
  const overDismissKey = overQuotas.length > 0 ? overQuotaDismissKey(overQuotas) : "";
  const [dismissedOverKey, setDismissedOverKey] = useState<string>(() => {
    try { return localStorage.getItem("baton.quotaBanner.dismissed") ?? ""; } catch { return ""; }
  });
  const dismissOverBanner = () => {
    setDismissedOverKey(overDismissKey);
    try { localStorage.setItem("baton.quotaBanner.dismissed", overDismissKey); } catch { /* ignore */ }
  };
  const showOverBanner = primaryOver !== null && dismissedOverKey !== overDismissKey;
  const primaryOverInfo = primaryOver ? overQuotaInfo(primaryOver) : null;
  const extraOvers = overQuotas.slice(1);
  const canAdjustOver = overQuotas.some((q) => overQuotaInfo(q).canAdjust);
  const allStandby = allQuotas.length > 0 && allQuotas.every((q) => q.standby);

  const handleDropOn = (targetUid: string, e: React.DragEvent) => {
    e.preventDefault();
    const src = dragUid || e.dataTransfer.getData("text/plain");
    setDragUid(null);
    setDropUid(null);
    if (!src || src === targetUid) return;
    const next = reorderOnDrop(visibleIds, pinnedOrder, src, targetUid, DEFAULT_MAX_PINS);
    void setSessionOrder(next);
  };

  const rowDrag = (uid: string): React.HTMLAttributes<HTMLElement> & { draggable: boolean } => ({
            draggable: true,
            onDragStart: (e) => {
              setDragUid(uid);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", uid);
            },
            onDragOver: (e) => {
              e.preventDefault();
              if (dropUid !== uid) setDropUid(uid);
            },
            onDragLeave: () => {
              if (dropUid === uid) setDropUid(null);
            },
            onDrop: (e) => handleDropOn(uid, e),
            onDragEnd: () => {
              setDragUid(null);
              setDropUid(null);
            },
  });
  const open = (s: Session) => {
    const id = sessionId(s.uid);
    if (heads.some(h => h.id === id)) select(id);
    else navigate(detailPath(s.uid));
  };
  if (isConnecting(connection)) {
    return (
      <section className="ln-screen ln-overview" data-testid="linear-overview" data-selected-head={selected}>
        <div className="ln-head">
          <h1 className="ln-title">{selectedHead ? "Điều phối phiên" : "Tổng quan"}</h1>
        </div>
        <ConnectingSkeleton />
      </section>
    );
  }

  return (
    <section className="ln-screen ln-overview" data-testid="linear-overview" data-selected-head={selected}>
      {/* Header */}
      <div className="ln-head">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="ln-title">{selectedHead ? "Điều phối phiên" : "Tổng quan"}</h1>
          <span className="orca-count">
            {sessions.length} phiên đang mở
          </span>
          {reviewCount > 0 && (
            <button type="button" className="ln-badge warn" onClick={() => navigate("/approvals")}>
              <Glyph name="CircleHelp" />{reviewCount} chờ duyệt
            </button>
          )}
          {connection.kind !== "live" && <span className="ln-badge warn">Dữ liệu mẫu, chưa nối máy chủ</span>}
        </div>

        <div className="ln-head-actions">
          <button type="button" className="ln-btn ghost sr-trigger" aria-expanded={reportsOpen} onClick={() => {
            setShowReports(!reportsOpen);
            if (report) { const next = new URLSearchParams(searchParams); next.delete("report"); setSearchParams(next); }
          }}><Glyph name="FileText" />Báo cáo{ready.length ? " (" + ready.length + ")" : ""}</button>
          <SessionCleanupMenu
            archivedCount={archivedCount}
            idleCount={idleCount}
            autoArchiveMinutes={autoArchiveIdleMinutes}
            onCleanup={async (action) => {
              if (action === "close") await closeArchived();
              else { await cleanupIdle("archive"); select("all"); setArchivedOpen(true); }
            }}
            onChangeAutoArchive={setAutoArchiveMinutes}
          />
          <button
            type="button"
            title="Standby chung" className={`ln-btn ln-hide-mob ${allStandby ? "danger" : "ghost"}`}
            onClick={() => {
              void setAllStandby(!allStandby);
            }}
          >
            <Glyph name="CirclePause" />Standby {allStandby ? "bật" : "tắt"}
          </button>
        </div>
      </div>

      {/* Offline error banner */}
      {connection.kind === "demo" && connection.reason === "offline" && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--k-bad)]/45 bg-[var(--k-bad)]/10 px-4 py-2.5 text-[12.5px]"
        >
          <Dot status="error" />
          <div className="min-w-0 flex-1">
            <strong className="text-[var(--k-bad-ink-2)]">Không kết nối được máy chủ Baton</strong> —{" "}
            <span className="text-[var(--k-ink)]">
              {connection.detail ?? "API không phản hồi"}. Các phiên trong <code className="ln-mono">tmux -L mulmoterminal</code> vẫn an toàn.
            </span>
          </div>
          <button type="button" className="ln-btn sm danger-solid" onClick={() => void refresh()}>
            Thử kết nối lại
          </button>
        </div>
      )}

      {/* Quota-stopped purple banner (replaces red over-quota banner when any session is paused mid-work) */}
      {quotaCount > 0 ? (
        <div
          role="status"
          data-testid="quota-stopped-banner"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--k-quota)]/45 bg-gradient-to-r from-[var(--k-quota)]/14 via-[var(--k-quota-bg-2)] to-[var(--k-surface)] px-4 py-2.5 text-[12.5px]"
        >
          <Dot status="quota" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-0">
              <strong className="text-[var(--k-quota-hi)]">
                {quotaCount} phiên dừng giữa chừng vì {quotaAccountNames} hết quota
              </strong>{" "}
              <span className="text-[var(--k-ink)]">
                Việc chưa xong.{quotaResetBanner ? ` ${quotaResetBanner}` : ""}
              </span>
            </div>
            <button
              type="button"
              className="ln-btn sm quota-solid"
              onClick={() => void handoffSession(quotaSessions[0])}
            >
              {quotaCount > 1 ? `Giao ${quotaCount} việc cho agent khác` : "Giao việc cho agent khác"}
            </button>
          </div>
          {notifPerm === "default" && (
            <button
              type="button"
              className="ln-btn sm ghost ln-hide-mob"
              onClick={async () => {
                if (typeof Notification !== "undefined") {
                  setNotifPerm(await Notification.requestPermission());
                }
              }}
            >
              Bật thông báo Windows
            </button>
          )}
        </div>
      ) : showOverBanner && primaryOver && primaryOverInfo ? (
        <div
          role="status"
          data-testid="quota-over-banner"
          className="ln-quota-notice flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-[13px]"
        >
          <Dot status="error" />
          <div className="min-w-0 flex-1 space-y-1">
            <div>
              <strong className="text-[var(--k-bad-ink-2)]">
                {fullName(primaryOver)} vượt ngưỡng{primaryOverInfo.windowLabel ? ` ${primaryOverInfo.windowLabel}` : ""} (
                {primaryOverInfo.percent >= 100
                  ? `100%${primaryOverInfo.resetClock ? ` - ${primaryOverInfo.resetClock}` : ""}`
                  : `${primaryOverInfo.percent}% / trần ${primaryOver.threshold}%${primaryOverInfo.resetClock ? ` - ${primaryOverInfo.resetClock}` : ""}`}
                )
              </strong>{" "}
              — Phiên đang chạy vẫn giữ nguyên, Baton tự dừng gửi thêm prompt.
            </div>
            {extraOvers.length > 0 && (
              <div className="text-[12.5px] text-[var(--ln-mute)]">
                Tài khoản khác cũng vượt ngưỡng:{" "}
                {extraOvers.map((q, idx) => {
                  const info = overQuotaInfo(q);
                  const detail = info.percent >= 100
                    ? `100%${info.resetClock ? ` - ${info.resetClock}` : ""}`
                    : `${info.percent}% / trần ${q.threshold}%${info.resetClock ? ` - ${info.resetClock}` : ""}`;
                  return (
                    <span key={q.key}>
                      {idx > 0 ? " - " : ""}
                      <strong className="text-[var(--ln-ink-hi)]">{fullName(q)}</strong>{" "}
                      {info.windowLabel ? `${info.windowLabel} ` : ""}{detail}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {canAdjustOver && (
              <button type="button" className="ln-btn sm ghost ln-hide-mob" onClick={() => navigate("/settings")}>
                Chỉnh ngưỡng
              </button>
            )}
            <button
              type="button"
              className="ln-btn sm ghost"
              aria-label="Ẩn thông báo"
              title="Ẩn thông báo"
              onClick={dismissOverBanner}
            >
              ×
            </button>
          </div>
        </div>
      ) : null}

      <OverviewResets />
      {reportsOpen && <ReportPanel key={JSON.stringify([report, reportFocus])}>
      <ReportStrip groups={historyReports} sessions={allSessions} conductor={conductor} focus={searchParams.get("report")} request={reportFocus}
        reply={(owner, board, title, quote) => {
          const draft = mailDraft("head:" + owner);
          const old = draft.snapshot().text;
          const prefix = `Về báo cáo “${title}” (${board.head.slice(0,8)}): `;
          draft.edit(quote ? appendQuote(old, quote.text, quote.source, quote.at) : old.endsWith(prefix) ? old : (old ? old + "\n" : "") + prefix);
          select(owner);
          setReplyRequest(prev => ({owner, title, seq:(prev?.seq ?? 0)+1}));
        }} />
      </ReportPanel>}
      {mailError && <div role="alert">{mailError} <button className="ln-link" onClick={reload}>Thử lại</button></div>}
      <div className="ln-mail-layout">
        {selectedHead ? <div className="ln-head-content"><HeadMailbox {...conversation} recordSent={recordSent} key={selectedHead.id} head={selectedHead} reportRequest={searchParams.get("report") ? `report-${reportFocus}` : undefined} replyRequest={replyRequest} previousBox={boxes[selectedHead.brain?.openedBy?.sessionId ?? ""]} initial={returnPoint?.head === selectedHead.id ? returnPoint : undefined} sessions={sessions} box={boxes[selectedHead.id]} live={connection.kind === "live"}
          asks={plans?.find(p => p.id === selectedHead.id)?.plan?.decisions.filter(d => d.answer === null) ?? []}
          tone={heads.indexOf(selectedHead) % 3} onName={() => nameHead(selectedHead.id, selectedHead.title)} onRetire={onRetire}
          onOpen={open} refresh={refresh} reload={reload} /></div> : <div className="ln-mail-list home-list">
          <WorkComposer heads={heads.flatMap(h => h.brain && !h.brain.ended && !h.brain.handedOffTo && !retiredIds.has(h.id)
            ? [{ id: h.id, brain: h.brain, title: boxes[h.id]?.name || sessionLabel(h.brain, agents[h.brain.agent].name).task }]
            : [])} onHead={select} />
          <div className="home-results">
          <div className="home-filters">
            <h2>Phiên đang mở</h2>
            <select aria-label="Trạng thái" value={filter} onChange={e => setFilter(e.target.value as FilterMode)}>
              <option value="all">Trạng thái</option>
              <option value="attn">Cần chú ý</option>
              <option value="running">Đang chạy</option>
              <option value="quota">Hết quota</option>
              <option value="idle">Đã xong</option>
            </select>
            <select aria-label="Thứ tự phiên" value={sortMode} onChange={e => setSortMode(e.target.value as SortMode)}>
              {(Object.keys(SORT_MODE_LABELS) as SortMode[]).map(k => <option key={k} value={k}>{SORT_MODE_LABELS[k]}</option>)}
            </select>
            <Glyph name="ListFilter" />
            <input type="search" value={query} onChange={e => setQuery(e.target.value)}
              placeholder="Lọc thư mục, agent hoặc việc" aria-label="Lọc phiên" className="ln-input" />
          </div>
          {plansError && <p role="alert">{plansError}</p>}
          {sessions.length === 0 ? (
            <div className="ln-card flex flex-col items-center gap-2.5 px-6 py-12 text-center">
              <div className="ln-mono grid size-13 place-items-center rounded-2xl border border-dashed border-[var(--k-line-2)] bg-[var(--k-bg)] text-lg font-bold text-[var(--k-mute)]">
                &gt;_
              </div>
              <h3 className="m-0 text-base font-bold text-[var(--k-ink-hi)]">Chưa có phiên agent nào đang chạy</h3>
              <p className="m-0 max-w-md text-[13px] text-[var(--k-mute)]">
                Nhập việc ở khung <span className="home-above">trên</span><span className="home-below">dưới</span> để giao đầu não hoặc mở phiên thẳng.
              </p>
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                <button type="button" className="ln-btn ghost" onClick={() => openNewSession()}>
                  Mở phiên mới
                </button>
                <button type="button" className="ln-btn ghost" onClick={() => navigate("/settings")}>
                  Kiểm tra hạn mức
                </button>
              </div>
            </div>
          ) : selected === "loose" && !loose.length ? (
            <p className="ln-mm-sub">Chưa có phiên lẻ.</p>
          ) : filtered.length === 0 ? (
            <div className="ln-card flex flex-col items-center gap-2 p-8 text-center">
              <strong className="text-[var(--k-ink-hi)]">Không tìm thấy phiên khớp bộ lọc</strong>
              <button
                type="button"
                className="ln-btn sm ghost"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Xoá bộ lọc
              </button>
            </div>
          ) : selected === "loose" ? (
            <SessionList compact
              pinned={filtered.filter((s) => pinRankOf(s.uid, pinnedOrder) !== null)}
              groups={groupSessions(
                filtered.filter((s) => pinRankOf(s.uid, pinnedOrder) === null),
                loose,
                [],
                false,
              )}
              sessions={sessions}
              unfiltered={filter === "all" && !query.trim()}
              plansRead={plans !== null}
              plansError={plansError}
              leads={orchestratorIds(sessions, plans ?? [])}
              pinnedOrder={pinnedOrder}
              usageById={usageById}
              dropTarget={dragUid !== null && dragUid !== dropUid ? dropUid : null}
              rowDrag={rowDrag}
              onContextMenu={openSessionMenu}
              onSessionKey={sessionKey}
              onOpen={open}
              onTogglePin={(uid) => {
                void setSessionOrder(togglePin(uid, pinnedOrder, DEFAULT_MAX_PINS));
              }}
              onArchive={(uid) => {
                void archiveSession(uid);
              }}
              onClose={
                connection.kind === "live"
                  ? async (uid) => {
                      await closeSession(sessions.find(s => s.uid === uid)?.terminalId ?? uid);
                      await refresh();
                    }
                  : undefined
              }
              onHandoff={(s) => {
                void handoffSession(s);
              }}
              onName={connection.kind === "live" ? nameGroup : undefined}
            />
          ) : (
            <div className="home-rows">
              {rows.map(({ id, session: s, title, kind, lines }) => {
                const lead = kind === "head";
                const task = (lead && boxes[id]?.name) || (s ? sessionLabel(s, agents[s.agent].name).task : title);
                const name = <span className="home-task" title={task}>
                  {lines.map((more, i) => <span key={i} aria-hidden="true"
                    className={`home-guide${more ? " more" : ""}${i === lines.length - 1 ? " join" : ""}`} />)}
                  <span className="home-name truncate">{s && pinnedOrder.includes(s.uid) && <Glyph name="Pin" />}{task}</span>
                  {kind !== "child" && <span className="home-role">{lead ? "Nhạc trưởng" : "Phiên lẻ"}</span>}
                </span>;
                if (!s) {
                  const ext = lead ? extHeads[id] : undefined;
                  if (!ext) return <div key={id} className="home-context" data-kind={kind}>{name}</div>;
                  const extCls = ext.state === "working" ? "info" : ext.state === "waiting" ? "warn" : "idle";
                  const extLabel = ext.state === "working" ? "Đang chạy" : ext.state === "waiting" ? "Chờ bạn" : "Rảnh";
                  const isAgy = ext.agent.toLowerCase().includes("antigravity") || ext.agent.toLowerCase().includes("agy");
                  return (
                    <div key={id} className="home-context ext-head" data-kind={kind}>
                      <div className="home-ext-top">
                        <div className="home-ext-left">
                          {name}
                          <span className={`home-ext-acc${isAgy ? " agy" : ""}`}>{ext.accountLabel}</span>
                        </div>
                        <div className="home-ext-right">
                          <span className={`home-ext-state ${extCls}`}>
                            <span className="home-ext-dot" aria-hidden="true" />
                            {extLabel}
                          </span>
                          {focusNotes[id] && <span className="home-ext-note">{focusNotes[id]}</span>}
                          {ext.canFocus && (
                            <button
                              type="button"
                              className="home-ext-open"
                              title={ext.windowTitle ? `Mở cửa sổ: ${ext.windowTitle}` : `Mở cửa sổ ${ext.accountLabel}`}
                              onClick={() => void openExternalWindow(id, ext, task)}
                            >
                              Mở cửa sổ ↗
                            </button>
                          )}
                        </div>
                      </div>
                      {ext.lastLine && <div className="home-ext-last" title={ext.lastLine}>Tin cuối: {ext.lastLine}</div>}
                    </div>
                  );
                }
                const status = statusMeta(s);
                return <div key={s.uid} className="home-row" data-kind={kind} data-drop={dragUid && dropUid === s.uid}
                  {...rowDrag(s.uid)} onContextMenu={e => openSessionMenu(e, s.uid)} onKeyDown={e => sessionKey(e, s.uid)}>
                  <button type="button" className={lead ? "home-open ln-cchip-head" : "home-open"} onClick={() => navigate(detailPath(s.uid))}>
                    {name}
                    <span className={"home-state " + status.cls}>
                      <Glyph name={status.cls === "good" ? "CircleCheck" : status.cls === "info" ? "Clock3" : "CircleHelp"} />
                      {s.status === "review" ? "Chờ bạn" : status.text}
                    </span>
                    <span className="home-agent"><Mascot agent={s.agent} lead={lead} status={s.status} size={20} />{agents[s.agent].name}</span>
                    <span className="home-dir truncate" title={s.rawCwd ?? s.dir}>{sidebarProject(s)}</span>
                    <span className="home-age">{openedFor(s.createdAt_ms)}</span>
                  </button>
                  <button type="button" aria-label={"Tuỳ chọn - " + task} onClick={e => openSessionMenu(e, s.uid)}><Glyph name="Ellipsis" /></button>
                </div>;
              })}
            </div>
          )}
          {!!ready.length && <button type="button" className="home-reports" onClick={() => select("all", ready[0].head)}>
            <Glyph name="FileText" /><strong>{ready.length} báo cáo chờ nhận</strong>
            <span className="truncate">{Object.values(ready[0].items)[0]?.title}</span>
            <span>Xem báo cáo</span><Glyph name="ChevronDown" />
          </button>}

          <ArchivedSessionsDrawer
            sessions={archivedSessions}
            count={archivedCount}
            open={archivedOpen}
            onToggle={() => setArchivedOpen((v) => !v)}
            onRestore={async (uid) => {
              await unarchiveSession(uid);
            }}
            onCloseOne={async (uid) => {
              await closeSession(uid);
              await Promise.all([refresh(), loadArchived()]);
            }}
            onCloseAll={async () => {
              await closeArchived();
            }}
          />
          </div>
        </div>}
      </div>
      {naming && (
        <NameGroupModal
          target={naming}
          onClose={() => setNaming(null)}
          onDone={() => {
            setNaming(null);
            reload(); void refresh();
          }}
        />
      )}
    </section>
  );
}
