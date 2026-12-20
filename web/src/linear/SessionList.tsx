import { handoffLabel } from "../lib/handoff";
// The "Danh sách" view: one column header for the page, pinned sessions on top, then sessions under
// the orchestrator that opened them, each group with its plan folded away.
import { useEffect, useState } from "react";
import { agents, type Session } from "../fixtures/data";
import { clock } from "../lib/accounts";
import type { SessionUsage } from "../lib/batonApi";
import { TASK_META, ageText, nextWave, shortDir, statusMeta, taskState, waitingOn, type Group, type Plan } from "../lib/sessionGroups";
import { pinRankOf } from "../lib/sessionOrder";
import { formatTokenCompact, formatTokenTooltip, hasDisplayableUsage } from "../lib/tokenUsage";
import { Dot, Icon, Mascot } from "../components/ui";

interface Shared {
  allSessions?: Session[];
  compact?: boolean;
  onContextMenu: (e: React.MouseEvent, uid: string) => void;
  onSessionKey: (e: React.KeyboardEvent, uid: string) => boolean;
  /** ids of the orchestrator sessions */
  leads: Set<string>;
  pinnedOrder: string[];
  usageById: Record<string, SessionUsage | null | undefined>;
  rowDrag: (uid: string) => React.HTMLAttributes<HTMLDivElement> & { draggable: boolean };
  dropTarget: string | null;
  onOpen: (s: Session) => void;
  onTogglePin: (uid: string) => void;
  onArchive: (uid: string) => void;
  /** undefined when the core is not connected, so the delete icon is hidden */
  onClose?: (uid: string) => Promise<void>;
  onHandoff: (s: Session) => void;
  /** undefined when the core is not connected, so naming a group is hidden */
  onName?: (g: Group) => void;
}

function RowActions({
  s,
  rank,
  onTogglePin,
  onArchive,
  onClose,
}: {
  s: Session;
  rank: number | null;
  onTogglePin: (uid: string) => void;
  onArchive: (uid: string) => void;
  onClose?: (uid: string) => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  const pinLabel = rank !== null ? `Bỏ ghim #${rank}` : "Ghim lên đầu (#1–#3)";
  return (
    <div className={`ln-row-acts ${armed ? "armed" : ""}`}>
      {!armed && (
        <button type="button" className={`ln-icon-btn ${rank !== null ? "is-on" : ""}`} title={pinLabel} aria-label={pinLabel} onClick={stop(() => onTogglePin(s.uid))}>
          <Icon name="pin" size={15} />
        </button>
      )}
      {!armed && s.status === "idle" && (
        <button type="button" className="ln-icon-btn" title="Lưu trữ (ẩn khỏi danh sách, giữ tmux)" aria-label="Lưu trữ phiên" onClick={stop(() => onArchive(s.uid))}>
          <Icon name="archive" size={15} />
        </button>
      )}
      {onClose &&
        (armed ? (
          <button
            type="button"
            disabled={busy}
            className="ln-btn sm danger-solid"
            onClick={stop(async () => {
              setBusy(true);
              try {
                await onClose(s.uid);
              } finally {
                setBusy(false);
                setArmed(false);
              }
            })}
          >
            {busy ? "…" : "Đóng?"}
          </button>
        ) : (
          <button type="button" className="ln-icon-btn danger" title="Đóng phiên" aria-label="Đóng phiên" onClick={stop(() => setArmed(true))}>
            <Icon name="trash" size={15} />
          </button>
        ))}
    </div>
  );
}

function Row({ s, child, warn, ...p }: Shared & { s: Session; child?: boolean; warn?: string | null }) {
  const st = statusMeta(s);
  const transferred = handoffLabel(s,p.allSessions ?? []);
  const usage = p.usageById[s.uid];
  const rank = pinRankOf(s.uid, p.pinnedOrder);
  const last = s.lines.map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
  return (
    <div
      {...p.rowDrag(s.uid)}
      role="button"
      tabIndex={0}
      onClick={() => p.onOpen(s)}
      onContextMenu={e => p.onContextMenu(e, s.uid)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && p.onSessionKey(e, s.uid)) return;
        if (e.key === "Enter" && e.target === e.currentTarget) p.onOpen(s);
      }}
      data-agent={s.agent}
      data-testid="session-row"
      className={`ln-list-cols ln-row ln-agent-edge ${p.dropTarget === s.uid ? "drop" : ""}`}
    >
      {p.compact ? <>
        <Mascot agent={s.agent} status={s.status} lead={false} size={28} />
        <span className="min-w-0"><span className="block truncate">{s.summary}</span>{transferred && <small className="ln-handoff-note">{transferred}</small>}<small>{shortDir(s)}</small></span>
        <span className={`ln-badge ${st.cls}`}><Dot status={s.status} background={s.background} />{st.text}</span>
        <small>{s.since}</small>
      </> : <><div>
        <span className={`ln-badge ${st.cls}`}>
          <Dot status={s.status} background={s.background} />
          {st.text}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        {child && <span className="ln-tree" aria-hidden="true" />}
        <Mascot agent={s.agent} status={s.status} lead={p.leads.has(s.uid)} size={28} />
        <strong className="ln-agent-name truncate">{agents[s.agent].name}</strong>
        {s.accountLabel && <span className="ln-acc-chip">{s.accountLabel}</span>}
        {rank !== null && <span className="ln-acc-chip ln-mono">#{rank}</span>}
      </div>
      <div className="min-w-0">
        <div className="truncate text-[var(--k-ink)]">{s.summary}</div>
        {transferred && <div className="ln-handoff-note">{transferred}</div>}
        <div className="ln-mono truncate text-[11px] text-[var(--k-mute)]">{shortDir(s)}</div>
        {warn && <div className="text-[11.5px] text-[var(--k-warn)]">{warn}</div>}
      </div>
      <span className="ln-mono text-[11.5px] text-[var(--k-mute)]">{ageText(s.createdAt_ms)}</span>
      <span className="ln-mono text-[11.5px] text-[var(--k-mute)]" title={hasDisplayableUsage(usage) ? formatTokenTooltip(usage) : undefined}>
        {hasDisplayableUsage(usage) ? formatTokenCompact(usage.total) : "—"}
      </span>
      <div className="ln-mono min-w-0 truncate text-[11.5px] text-[var(--k-mute)]">
        {s.status === "quota" ? (
          <button
            type="button"
            className="ln-btn sm quota-outline"
            onClick={(e) => {
              e.stopPropagation();
              p.onHandoff(s);
            }}
          >
            Giao agent khác
          </button>
        ) : (
          last
        )}
      </div>
      </>}
      <RowActions s={s} rank={rank} onTogglePin={p.onTogglePin} onArchive={p.onArchive} onClose={p.onClose} />
    </div>
  );
}

function PlanView({ plan, byId }: { plan: Plan; byId: Map<string, Session> }) {
  const written = Date.parse(plan.updatedAt);
  return (
    <div className="ln-plan">
      <div className="flex min-w-0 flex-col gap-2 text-[12px] text-[var(--k-mute)]">
        {plan.decisions.map((d, i) =>
          d.answer === null ? (
            <div key={d.id} className="ln-plan-ask">
              <div className="text-[12.5px] text-[var(--k-ink)]">
                <strong className="text-[var(--k-ink-hi)]">Câu {i + 1}.</strong> {d.question}
              </div>
              <div>
                {d.suggest && `Nhạc trưởng đề xuất: ${d.suggest.replace(/\.$/, "")}. `}Trả lời trong phiên nhạc trưởng.
              </div>
            </div>
          ) : (
            <div key={d.id}>
              Câu {i + 1}. {d.question} Đã trả lời: {d.answer}
            </div>
          ),
        )}
        {plan.note && <div>{plan.note}</div>}
        {!Number.isNaN(written) && <div>Ghi lúc {clock(written / 1000)}</div>}
      </div>
      {plan.waves.map((w, i) => (
        <div key={i} className="min-w-0">
          <h3 className="m-0 pb-1 text-[12px] font-semibold text-[var(--k-ink-hi)]">{w.name}</h3>
          {w.tasks.map((t) => {
            const st = TASK_META[taskState(t, plan, byId)];
            return (
              <div key={t.id} className="ln-plan-task">
                <span className="truncate" title={[t.title, t.role].filter(Boolean).join(" - ")}>
                  {t.title}
                </span>
                <span className={`ln-badge ${st.cls}`}>{st.text}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PlanPanel({ g, byId, plansRead, plansError }: { g: Group; byId: Map<string, Session>; plansRead: boolean; plansError: string | null }) {
  const file = `~/.mulmoterminal/plans/${g.key}.json`;
  if (g.plan) return <PlanView plan={g.plan} byId={byId} />;
  const text = g.planError
    ? `File kế hoạch lỗi: ${g.planError}. Nhạc trưởng ghi lại ${file}.`
    : plansError
      ? `Không đọc được kế hoạch: ${plansError}.`
      : !plansRead
        ? "Đang đọc kế hoạch…"
        : `Chưa có kế hoạch. Nhạc trưởng ghi ${file} theo docs/DIEU-PHOI.md.`;
  return (
    <div role={g.planError || plansError ? "alert" : "status"} className="border-t border-[var(--k-line)] px-5 py-2.5 text-[12px] break-all text-[var(--k-mute)]">
      {text}
    </div>
  );
}

export function SessionList({
  pinned,
  groups,
  sessions,
  unfiltered,
  plansRead,
  plansError,
  ...shared
}: Shared & { pinned: Session[]; groups: Group[]; sessions: Session[]; unfiltered: boolean; plansRead: boolean; plansError: string | null }) {
  const [folded, setFolded] = useState<string[]>([]);
  const [open, setOpen] = useState<string[]>([]);
  const flip = (set: typeof setFolded, key: string) => set((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  const byId = new Map(sessions.map((s) => [s.uid, s]));

  return (
    <div className={`flex flex-col gap-3${shared.compact ? " ln-compact-list" : ""}`}>
      {(!shared.compact || pinned.length > 0) && <div className="ln-card overflow-hidden">
        {!shared.compact && <div className="ln-list-cols ln-list-head">
          <span>Trạng thái</span>
          <span>Agent</span>
          <span>Việc</span>
          <span>Đã mở</span>
          <span>Token</span>
          <span>Dòng cuối</span>
        </div>
        }
        {pinned.map((s) => (
          <Row key={s.uid} s={s} allSessions={sessions} {...shared} />
        ))}
      </div>

      }
      {groups.map((g) => {
        const isFolded = folded.includes(g.key);
        const isOpen = open.includes(g.key);
        const next = unfiltered && g.plan ? nextWave(g.plan) : null;
        const plan = g.plan;
        const early = (s: Session): string | null => {
          const task = plan?.waves.flatMap((w) => w.tasks).find((t) => t.sessionId === s.uid && taskState(t, plan, byId) === "early");
          return task && plan ? `Đang chạy khi câu ${waitingOn(task, plan)[0]} chưa được trả lời` : null;
        };
        const stats = g.planable
          ? `${g.workers} thợ, ${g.running} đang chạy${g.wave ? `, đợt ${g.wave.at}/${g.wave.of}` : ""}`
          : `${g.sessions.length} phiên`;
        return (
          <div key={g.key} className="ln-card overflow-hidden" data-testid="session-group">
            <div className="ln-group-head">
              <button type="button" aria-expanded={!isFolded} className="ln-group-name" onClick={() => flip(setFolded, g.key)}>
                <span aria-hidden="true" className="w-3 shrink-0">
                  {isFolded ? "▸" : "▾"}
                </span>
                <strong className="truncate">{g.title}</strong>
              </button>
              {g.by && <span className="text-[12px] text-[var(--k-mute)]">{g.by}</span>}
              <span className="text-[12px] text-[var(--k-mute)]">{stats}</span>
              <span className="ml-auto flex items-center gap-2">
                {g.planError && <span className="ln-badge bad">Kế hoạch lỗi</span>}
                {g.pending.length > 0 && <span className="ln-badge warn">{g.pending.length} câu chờ bạn</span>}
                {g.planable && (
                  <button type="button" aria-expanded={isOpen} className="ln-btn sm ghost" onClick={() => flip(setOpen, g.key)}>
                    {isOpen ? "Thu kế hoạch" : "Xem kế hoạch"}
                  </button>
                )}
                {shared.onName && g.key !== "huy" && g.sessions.length > 0 && (g.key === "unknown" || g.key.startsWith("agent:") || g.planable) && (
                  <button type="button" className={`ln-btn sm${g.key === "unknown" ? "" : " ghost"}`} onClick={() => shared.onName!(g)}>
                    {g.key === "unknown" ? "Ghi người mở" : "Đổi tên"}
                  </button>
                )}
              </span>
            </div>
            {g.planable && isOpen && <PlanPanel g={g} byId={byId} plansRead={plansRead} plansError={plansError} />}
            {!isFolded && (
              <>
                {g.sessions.map((s) => (
                  <Row key={s.uid} s={s} allSessions={sessions} child={s.uid !== g.orchestratorUid} warn={early(s)} {...shared} />
                ))}
                {next && (
                  <div className="ln-list-cols ln-row waiting">
                    <div>
                      <span className="ln-badge">Chưa mở</span>
                    </div>
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="ln-tree" aria-hidden="true" />
                      <strong className="truncate">{next.name}</strong>
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[var(--k-ink)]">{next.title}</div>
                      <div className="ln-mono truncate text-[11px] text-[var(--k-mute)]">{next.wait}</div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
