import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { createChat } from "../lib/chatApi";
import { fetchHistory, fetchHistoryDetail, fetchHistoryStatus, type HistoryDetail, type HistoryStatus } from "../lib/historyApi";
import {
  CLEANUP_HINT,
  HISTORY_AGENTS,
  agentLabel,
  badgesOf,
  blocksOf,
  emptyFilters,
  groupByDay,
  importRows,
  importSummary,
  listQuery,
  sizeLabel,
  spanLabel,
  splitSnippet,
  toggleAgent,
  toolsLabel,
  turnsLabel,
  whenLabel,
  type Filters,
  type HistoryAgent,
  type HistoryItem,
} from "../lib/historyModel";
import { CopyBtn, MessageBody } from "./MessageBody";
import "./chat.css";
import "./history.css";

const PAGE = 50;
const CLEANUP_KEY = "baton.history.cleanupHint";

const inkOf = (a: HistoryAgent): string => `var(--k-${a === "gemini" ? "antigravity" : a}-ink)`;
const Mark = ({ agent }: { agent: HistoryAgent }) => (
  <span className="hs-ag" style={{ color: inkOf(agent) }} aria-hidden="true">
    {HISTORY_AGENTS.find((x) => x.id === agent)?.glyph}
  </span>
);

const ruler = (cwd: string | null): string => (cwd ? cwd.split("/").slice(-2).join("/") : "");

function Snippet({ text }: { text: string }) {
  return (
    <div className="hs-sn">
      {splitSnippet(text).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </div>
  );
}

function CleanupNote({ days }: { days: number | null }) {
  return (
    <div className="hs-note warn">
      Claude Code {days === null ? "mặc định xoá" : `đang xoá`} lịch sử sau {days ?? 30} ngày. Baton đã sao lưu bản gốc, nhưng nên đặt thêm {" "}
      <code className="ln-mono">cleanupPeriodDays</code> trong <code className="ln-mono">~/.claude/settings.json</code> để Claude tự giữ lâu hơn. <CopyBtn text={CLEANUP_HINT} label="Chép dòng cấu hình" />
    </div>
  );
}

function ImportView({ status }: { status: HistoryStatus }) {
  const rows = importRows(status.progress);
  const total = status.progress.sources.reduce((n, s) => n + s.files, 0);
  return (
    <div className="hs-imp">
      <h3>Nhập lịch sử từ các agent</h3>
      <p className="m-0 text-[var(--k-mute)]">
        Tìm thấy {total} phiên trên {status.progress.sources.filter((s) => s.files > 0).length} nguồn. File gốc chỉ đọc, không bị sửa. Bản sao nằm trên máy này, không đồng bộ đi đâu.
      </p>
      {rows.map((r) => (
        <div className="hs-src" key={r.agent}>
          <Mark agent={r.agent} />
          <div>
            {agentLabel(r.agent)}
            <small className="ln-mono">{r.root ? `${r.root} - ${sizeLabel(r.bytes)}` : "không thấy thư mục lịch sử"}</small>
          </div>
          <div className="hs-trk"><span style={{ width: `${r.pct}%` }} /></div>
          <span className={`hs-pill ${r.tone === "ok" ? "ok" : r.tone === "warn" ? "warn" : ""}`}>{r.label}</span>
        </div>
      ))}
      {status.cleanup.short && <CleanupNote days={status.cleanup.days} />}
    </div>
  );
}

function Preview({ item, detail, onOlder, busy }: { item: HistoryItem; detail: HistoryDetail | null; onOlder: () => void; busy: boolean }) {
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const blocks = useMemo(() => blocksOf(detail?.turns ?? []), [detail]);
  const open = async () => {
    if (!item.cwd) return;
    setErr(null);
    try {
      const r = await createChat({ cwd: item.cwd, title: item.title ? `Tiếp: ${item.title}`.slice(0, 120) : undefined });
      navigate(`/chat/${encodeURIComponent(r.sessionId)}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không mở được hộp thoại");
    }
  };
  return (
    <div className="hs-prev">
      <div className="hs-ph">
        <h3>{item.title ?? "(không có tiêu đề)"}</h3>
        <div className="ln-mono text-[12px] text-[var(--k-mute)]">
          {agentLabel(item.agent)} - {ruler(item.cwd) || "không rõ thư mục"} - {whenLabel(item.updatedAt)}
        </div>
        <div className="hs-acts">
          {detail?.resumable && (
            <button type="button" className="ln-btn sm primary" onClick={() => void open()} title="Mở một hộp thoại Claude mới trong cùng thư mục (chưa nối lại đúng phiên cũ)">
              Mở hộp thoại ở thư mục này
            </button>
          )}
          {detail && <CopyBtn text={item.cwd ?? ""} label="Chép đường dẫn" />}
        </div>
        {err && <div className="ch-err mt-2">{err}</div>}
      </div>
      <div className="hs-pv">
        {detail?.from === "snapshot" && <div className="hs-note">CLI đã xoá file gốc. Đang đọc bản sao lưu của Baton (chỉ đọc).</div>}
        {item.partial && <div className="hs-note">{item.agent === "antigravity" ? "Antigravity lưu dạng protobuf: Baton chỉ liệt kê được cuộc hội thoại, chưa đọc được nội dung." : "Chỉ đọc được một phần lịch sử của agent này."}</div>}
        {detail && detail.start > 0 && (
          <button type="button" className="hs-note" disabled={busy} onClick={onOlder}>
            Xem {Math.min(detail.start, 60)} lượt cũ hơn ({detail.start} chưa hiện)
          </button>
        )}
        {blocks.map((b, i) =>
          b.k === "user" ? (
            <div key={i} className="ch-user">{b.text}</div>
          ) : b.k === "assistant" ? (
            <div key={i} className="ch-asst">
              <span className="ch-sp" aria-hidden="true">✻</span>
              <div className="ch-body"><MessageBody text={b.text} bold /></div>
            </div>
          ) : (
            <details key={i} className="ch-chip">
              <summary>{toolsLabel(b)}</summary>
              {b.tools.map((t, n) => (
                <div key={n} className="ln-mono text-[12px] text-[var(--k-mute)]">
                  <b>{t.tool}</b> {t.input}
                  {t.error ? " - lỗi" : ""}
                </div>
              ))}
            </details>
          ),
        )}
        {!detail && <div className="hs-empty">Đang đọc…</div>}
        {detail && blocks.length === 0 && !item.partial && <div className="hs-empty">Phiên này chưa có nội dung.</div>}
      </div>
    </div>
  );
}

export function LinearHistory() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("s");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<HistoryStatus | null>(null);
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hideHint, setHideHint] = useState(() => {
    try {
      return localStorage.getItem(CLEANUP_KEY) === "1";
    } catch {
      return false;
    }
  });
  const running = status?.progress.state === "running";
  const lastDone = useRef<number | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setFilters((f) => (f.q === q ? f : { ...f, q })), 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const loadStatus = useCallback(() => fetchHistoryStatus().then(setStatus, (e: unknown) => setError(e instanceof Error ? e.message : "Không đọc được lịch sử")), []);
  useEffect(() => {
    void loadStatus();
    const t = window.setInterval(() => void loadStatus(), running ? 1500 : 15_000);
    return () => window.clearInterval(t);
  }, [loadStatus, running]);

  const query = listQuery(filters);
  const reload = useCallback(() => {
    fetchHistory(query).then(
      (r) => {
        setItems(r.items);
        setTotal(r.total);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : "Không đọc được lịch sử"),
    );
  }, [query]);
  useEffect(reload, [reload]);
  // a finished pass (or one still adding sessions) changes the list under the same filters
  const doneAt = status?.progress.finishedAt ?? null;
  useEffect(() => {
    if (lastDone.current !== doneAt) {
      if (lastDone.current !== null) reload();
      lastDone.current = doneAt;
    }
  }, [doneAt, reload]);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(reload, 3000);
    return () => window.clearInterval(t);
  }, [running, reload]);

  const more = async () => {
    const r = await fetchHistory(listQuery(filters, items.length));
    setItems((cur) => [...cur, ...r.items]);
  };

  const item = items.find((i) => i.key === selected) ?? null;
  useEffect(() => {
    setDetail(null);
    if (!selected) return;
    let dead = false;
    fetchHistoryDetail(selected).then((d) => !dead && setDetail(d), () => !dead && setDetail(null));
    return () => {
      dead = true;
    };
  }, [selected]);
  const older = async () => {
    if (!selected || !detail) return;
    setBusy(true);
    try {
      const d = await fetchHistoryDetail(selected, detail.start);
      setDetail({ ...d, turns: [...d.turns, ...detail.turns] });
    } finally {
      setBusy(false);
    }
  };
  const pick = (key: string) => setParams((p) => (p.set("s", key), p), { replace: true });

  if (status && running && status.sessions === 0) {
    return (
      <div className="hs">
        <div className="min-h-0 overflow-auto"><ImportView status={status} /></div>
        <div className="hs-status"><span>{importSummary(status.progress)}</span></div>
      </div>
    );
  }

  const groups = groupByDay(items);
  const setAgent = (a: HistoryAgent) => setFilters((f) => toggleAgent(f, a));
  const showHint = status?.cleanup.short && !hideHint;
  return (
    <div className="hs">
      <div className="hs-page">
        <div className="hs-rail">
          <div className="hs-lbl">Agent</div>
          {HISTORY_AGENTS.map((a) => (
            <button key={a.id} type="button" className={`hs-chk ${filters.agents.includes(a.id) ? "on" : ""}`} onClick={() => setAgent(a.id)} aria-pressed={filters.agents.includes(a.id)}>
              <span className={`hs-box ${filters.agents.includes(a.id) ? "on" : ""}`}>{filters.agents.includes(a.id) ? "✓" : ""}</span>
              <Mark agent={a.id} />
              {a.label}
              <em>{a.id === "antigravity" ? "chỉ liệt kê" : (status?.agents[a.id] ?? 0)}</em>
            </button>
          ))}
          <div className="hs-lbl">Dự án</div>
          {(status?.projects ?? []).slice(0, 8).map((p) => (
            <button key={p.name} type="button" className={`hs-chk ${filters.project === p.name ? "on" : ""}`} onClick={() => setFilters((f) => ({ ...f, project: f.project === p.name ? null : p.name }))}>
              <span className="truncate">{p.name}</span>
              <em>{p.count}</em>
            </button>
          ))}
          <div className="hs-lbl">Thời gian</div>
          <button type="button" className={`hs-chk ${filters.days === null && !filters.edits ? "on" : ""}`} onClick={() => setFilters((f) => ({ ...f, days: null, edits: false }))}>Tất cả</button>
          <button type="button" className={`hs-chk ${filters.days === 30 ? "on" : ""}`} onClick={() => setFilters((f) => ({ ...f, days: f.days === 30 ? null : 30 }))}>30 ngày qua</button>
          <button type="button" className={`hs-chk ${filters.edits ? "on" : ""}`} onClick={() => setFilters((f) => ({ ...f, edits: !f.edits }))}>
            Có lệnh sửa tệp<em>{status?.edits ?? 0}</em>
          </button>
        </div>
        <div className="hs-list">
          <div className="hs-search">
            <input className="hs-in" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm trong mọi cuộc hội thoại" aria-label="Tìm trong lịch sử" />
            <select className="hs-in" style={{ flex: "none", width: 120 }} value={filters.sort} onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value as Filters["sort"] }))} aria-label="Sắp xếp">
              <option value="recent">Mới nhất</option>
              <option value="relevance">Khớp nhất</option>
            </select>
          </div>
          <div className="hs-scroll">
            {showHint && (
              <div className="px-4 pb-2">
                <CleanupNote days={status?.cleanup.days ?? null} />
                <button
                  type="button"
                  className="ln-btn sm ghost mt-1"
                  onClick={() => {
                    setHideHint(true);
                    try {
                      localStorage.setItem(CLEANUP_KEY, "1");
                    } catch {
                      // not remembered
                    }
                  }}
                >
                  Ẩn nhắc này
                </button>
              </div>
            )}
            {running && status && <div className="px-4 pb-2"><div className="hs-note">{importSummary(status.progress)}…</div></div>}
            {error && <div className="ch-err mx-4">{error}</div>}
            {groups.map((g) => (
              <div key={g.label}>
                <div className="hs-day">{g.label}</div>
                {g.items.map((i) => (
                  <button key={i.key} type="button" className={`hs-item ${i.key === selected ? "on" : ""}`} onClick={() => pick(i.key)}>
                    <Mark agent={i.agent} />
                    <div className="min-w-0">
                      <b>{i.title ?? "(không có tiêu đề)"}</b>
                      {i.snippet && <Snippet text={i.snippet} />}
                      <div className="hs-meta">
                        {i.project && <span className="ln-mono">{i.project}</span>}
                        {!i.partial && i.turns > 0 && <span>{turnsLabel(i.turns)}</span>}
                        {spanLabel(i.startedAt, i.updatedAt) && !i.partial && <span>{spanLabel(i.startedAt, i.updatedAt)}</span>}
                        {badgesOf(i).map((b) => (
                          <span key={b.label} className={`hs-pill ${b.tone}`}>{b.label}</span>
                        ))}
                      </div>
                    </div>
                    <span className="ln-mono text-[12px] text-[var(--k-mute)]">{whenLabel(i.updatedAt)}</span>
                  </button>
                ))}
              </div>
            ))}
            {items.length < total && (
              <div className="p-4 text-center"><button type="button" className="ln-btn sm" onClick={() => void more()}>Tải thêm ({total - items.length})</button></div>
            )}
            {status && items.length === 0 && !error && <div className="hs-empty">{filters.q || filters.agents.length || filters.project || filters.days || filters.edits ? "Không có phiên nào khớp bộ lọc." : "Chưa có lịch sử nào."}</div>}
          </div>
        </div>
        {item ? <Preview item={item} detail={detail} onOlder={() => void older()} busy={busy} /> : <div className="hs-prev"><div className="hs-empty">Chọn một cuộc hội thoại để xem.</div></div>}
      </div>
      <div className="hs-status">
        <span>Chỉ mục: {status?.sessions ?? 0} phiên - {sizeLabel(status?.snapshotBytes ?? 0)} bản sao</span>
        {status?.progress.finishedAt && <span>Quét lần cuối {whenLabel(status.progress.finishedAt)}</span>}
      </div>
    </div>
  );
}
