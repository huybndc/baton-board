import { useCallback, useEffect, useRef, useState } from "react";
import {
  captureSessionTimelinePoint,
  fetchSessionChanges,
  fetchSessionChangesSummary,
  fetchSessionFileDiff,
  fetchSessionTimeline,
  fetchSessionTimelinePoint,
  summarizeSessionTimelinePoint,
  type ChangeStatus,
  type SessionChanges,
  type SessionChangesSummary,
  type SessionFileDiff,
  type TimelinePoint,
  type TimelinePointSummary,
} from "../lib/batonApi";
import "./changes.css";

interface Props {
  sessionId: string;
  open: boolean;
  onClose: () => void;
  onCountChange?: (count: number) => void;
  refreshKey?: string | number;
}

const ACTION_LABEL: Record<ChangeStatus, { text: string; cls: "add" | "mod" | "del" }> = {
  added: { text: "Thêm mới", cls: "add" },
  untracked: { text: "File mới", cls: "add" },
  modified: { text: "Sửa", cls: "mod" },
  renamed: { text: "Đổi tên", cls: "mod" },
  copied: { text: "Sao chép", cls: "mod" },
  deleted: { text: "Xoá", cls: "del" },
  conflicted: { text: "Xung đột", cls: "del" },
};

function lineClass(line: string): "hunk" | "add" | "del" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "del";
  return "ctx";
}

function clockHHMM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function ChangesPane({ sessionId, open, onClose, onCountChange, refreshKey }: Props) {
  const [mode, setMode] = useState<"groq" | "code" | "timeline">("groq");
  const [changes, setChanges] = useState<SessionChanges | null>(null);
  const [summary, setSummary] = useState<SessionChangesSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filesExpanded, setFilesExpanded] = useState(false);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<SessionFileDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  // Step 3B — Timeline checkpoints (0 token + Method A Groq on click)
  const [points, setPoints] = useState<TimelinePointSummary[]>([]);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [pointDetail, setPointDetail] = useState<TimelinePoint | null>(null);
  const [pointFile, setPointFile] = useState<string | null>(null);
  const [loadingPoint, setLoadingPoint] = useState(false);
  const [summarizingPoint, setSummarizingPoint] = useState(false);
  const [capturing, setCapturing] = useState(false);

  const [width, setWidth] = useState(480);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const loadTimeline = useCallback(async () => {
    try {
      const tl = await fetchSessionTimeline(sessionId);
      setPoints(tl.points);
      if (tl.points.length > 0 && (!selectedPointId || !tl.points.some((p) => p.pointId === selectedPointId))) {
        setSelectedPointId(tl.points[0].pointId);
      }
    } catch {
      setPoints([]);
    }
  }, [sessionId, selectedPointId]);

  const loadAll = useCallback(
    async (refreshGroq = false) => {
      setLoading(true);
      setErr(null);
      try {
        const [ch] = await Promise.all([fetchSessionChanges(sessionId), loadTimeline()]);
        setChanges(ch);
        onCountChange?.(ch.summary.files);
        if (ch.files.length > 0 && (!selectedPath || !ch.files.some((f) => f.path === selectedPath))) {
          setSelectedPath(ch.files[0].path);
        }
        setSummarizing(true);
        try {
          const sum = await fetchSessionChangesSummary(sessionId, refreshGroq);
          setSummary(sum);
        } finally {
          setSummarizing(false);
        }
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Không tải được thay đổi của phiên");
      } finally {
        setLoading(false);
      }
    },
    [sessionId, onCountChange, selectedPath, loadTimeline],
  );

  // Lightweight background count fetch when session changes so header badge stays accurate
  useEffect(() => {
    let cancelled = false;
    fetchSessionChanges(sessionId)
      .then((ch) => {
        if (cancelled) return;
        setChanges(ch);
        onCountChange?.(ch.summary.files);
      })
      .catch(() => {
        if (!cancelled) onCountChange?.(0);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, refreshKey, onCountChange]);

  useEffect(() => {
    if (!open) return;
    void loadAll(false);
  }, [open, sessionId, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || mode !== "code" || !selectedPath) return;
    let cancelled = false;
    setLoadingDiff(true);
    fetchSessionFileDiff(sessionId, selectedPath)
      .then((d) => {
        if (!cancelled) setDiff(d);
      })
      .catch((e) => {
        if (!cancelled) setDiff({ sessionId, cwd: "", path: selectedPath, status: "clean", binary: false, truncated: false, diff: e instanceof Error ? e.message : "Lỗi đọc diff" });
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, sessionId, selectedPath]);

  // Load selected timeline checkpoint detail + Method A on-demand Groq summary if not yet summarized
  useEffect(() => {
    if (!open || mode !== "timeline" || !selectedPointId) return;
    let cancelled = false;
    setLoadingPoint(true);
    fetchSessionTimelinePoint(sessionId, selectedPointId)
      .then(async ({ point }) => {
        if (cancelled) return;
        setPointDetail(point);
        setPointFile(point.files[0]?.path ?? null);
        setLoadingPoint(false);
        if (point.groq?.source !== "groq" && point.files.length > 0) {
          setSummarizingPoint(true);
          try {
            const res = await summarizeSessionTimelinePoint(sessionId, point.pointId, false);
            if (cancelled) return;
            setPointDetail(res.point);
            if (res.point.groq?.source === "groq") {
              setPoints((prev) =>
                prev.map((p) => (p.pointId === res.point.pointId ? { ...p, label: res.point.label, groq: res.point.groq } : p)),
              );
            }
          } catch {
            // keep 0-token placeholder
          } finally {
            if (!cancelled) setSummarizingPoint(false);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setPointDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingPoint(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, sessionId, selectedPointId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const next = Math.max(320, Math.min(window.innerWidth * 0.68, window.innerWidth - e.clientX));
      setWidth(Math.round(next));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      setDragging(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  if (!open) return null;

  const files = changes?.files ?? [];
  const openCodeFor = (p: string) => {
    setSelectedPath(p);
    setMode("code");
  };

  const handleCapturePoint = async () => {
    setCapturing(true);
    try {
      const res = await captureSessionTimelinePoint(sessionId);
      await loadTimeline();
      if (res.point) {
        setSelectedPointId(res.point.pointId);
        setMode("timeline");
      }
    } finally {
      setCapturing(false);
    }
  };

  const groqMetaText = summarizing
    ? "Groq - Đang tóm tắt bằng tiếng Việt…"
    : summary?.source === "groq"
      ? `Groq - ${summary.cached ? "Đã lưu đệm theo diff" : `Vừa tóm (${(summary.durationMs / 1000).toFixed(1)}s)`} - 0 token Claude/Codex`
      : summary?.source === "clean"
        ? "Chưa có thay đổi chưa commit"
        : "Dự phòng 0 token (chưa có khoá Groq hoặc Groq bận)";

  const activePointDiff = pointDetail && pointFile ? pointDetail.diffs[pointFile] : null;

  return (
    <>
      <div
        className={`cp-resizer${dragging ? " dragging" : ""}`}
        role="separator"
        aria-orientation="vertical"
        title="Kéo để đổi rộng khung - Nháy đúp đặt lại"
        onMouseDown={() => {
          draggingRef.current = true;
          setDragging(true);
        }}
        onDoubleClick={() => setWidth(480)}
      />
      <aside className="cp-pane" style={{ width }} aria-label="Thay đổi của phiên" data-testid="changes-pane">
        <div className="cp-head">
          <span className="cp-title">Thay đổi</span>
          {changes?.branch && (
            <span className="cp-branch ln-mono" title={changes.branch}>
              {changes.branch}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {mode === "timeline" ? (
            <button type="button" className="ln-btn sm ghost" disabled={capturing} onClick={() => void handleCapturePoint()}>
              {capturing ? "Đang lưu…" : "+ Lưu mốc"}
            </button>
          ) : (
            <button type="button" className="ln-btn sm ghost" disabled={loading} onClick={() => void loadAll(false)}>
              {loading ? "Đang tải…" : "Làm mới"}
            </button>
          )}
          <button type="button" className="ln-btn sm ghost" aria-label="Đóng ngăn Thay đổi" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="cp-subbar">
          <div className="ln-seg" role="tablist" aria-label="Kiểu xem thay đổi">
            <button type="button" role="tab" aria-selected={mode === "groq"} className={mode === "groq" ? "on" : ""} onClick={() => setMode("groq")}>
              Tóm tắt (Groq)
            </button>
            <button type="button" role="tab" aria-selected={mode === "code"} className={mode === "code" ? "on" : ""} onClick={() => setMode("code")}>
              Mã nguồn
            </button>
            <button type="button" role="tab" aria-selected={mode === "timeline"} className={mode === "timeline" ? "on" : ""} onClick={() => setMode("timeline")}>
              Mốc{points.length > 0 ? ` (${points.length})` : ""}
            </button>
          </div>
          {changes && mode !== "timeline" && (
            <div className="cp-stats">
              <span>{changes.summary.files} file</span>
              <span className="cp-add ln-mono">+{changes.summary.additions}</span>
              <span className="cp-del ln-mono">-{changes.summary.deletions}</span>
            </div>
          )}
          {mode === "timeline" && <span className="cp-stats">0 token - tối đa 20</span>}
        </div>

        {err && <div className="cp-empty" role="alert">{err}</div>}

        {!err && mode === "groq" && (
          <div className="cp-groq-view">
            <div className="cp-groq-bar">
              <span className="cp-meta">{groqMetaText}</span>
              {files.length > 0 && (
                <button type="button" disabled={summarizing} onClick={() => void loadAll(true)}>
                  {summarizing ? "…" : "Tóm lại"}
                </button>
              )}
            </div>

            {summary && (
              <>
                <section className="cp-block">
                  <span className="cp-label">Vừa làm gì</span>
                  <p className="cp-headline">{summary.headline}</p>
                </section>

                {summary.bullets.length > 0 && (
                  <section className="cp-block">
                    <span className="cp-label">Điểm thay đổi chính</span>
                    <ul className="cp-bullets">
                      {summary.bullets.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </section>
                )}

                <div className={`cp-safety ${summary.safety.ok ? "ok" : "warn"}`}>
                  {summary.safety.ok ? "✓ " : "⚠ "}
                  {summary.safety.note}
                </div>
              </>
            )}

            {files.length > 0 && (
              <div>
                <button
                  type="button"
                  className="cp-files-toggle"
                  aria-expanded={filesExpanded}
                  onClick={() => setFilesExpanded((v) => !v)}
                >
                  <span>Chi tiết {changes?.summary.files ?? files.length} file đã chạm (bấm để xem mã)</span>
                  <span>{filesExpanded ? "▴" : "▾"}</span>
                </button>
                {filesExpanded && (
                  <div className="cp-mini-files">
                    {files.map((f) => {
                      const tag = ACTION_LABEL[f.status];
                      return (
                        <button key={f.path} type="button" className="cp-mini-row" onClick={() => openCodeFor(f.path)}>
                          <span className={`cp-tag ${tag.cls}`}>{tag.text}</span>
                          <span className="cp-fpath ln-mono" title={f.path}>
                            {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                          </span>
                          <span className="cp-add ln-mono">+{f.additions}</span>
                          {f.deletions > 0 && <span className="cp-del ln-mono">-{f.deletions}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!err && mode === "code" && (
          <div className="cp-code-view">
            {files.length === 0 ? (
              <div className="cp-empty">Chưa có file thay đổi nào trong phiên này.</div>
            ) : (
              <>
                <div className="cp-file-list" role="listbox" aria-label="Danh sách file thay đổi">
                  {files.map((f) => {
                    const tag = ACTION_LABEL[f.status];
                    const active = f.path === selectedPath;
                    return (
                      <button
                        key={f.path}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`cp-file-row${active ? " on" : ""}`}
                        onClick={() => setSelectedPath(f.path)}
                      >
                        <span className={`cp-tag ${tag.cls}`}>{tag.text}</span>
                        <span className="cp-fpath ln-mono" title={f.path}>
                          {f.path}
                        </span>
                        <span className="cp-add ln-mono">+{f.additions}</span>
                        {f.deletions > 0 && <span className="cp-del ln-mono">-{f.deletions}</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="cp-diff-head">
                  <button type="button" className="ln-btn sm ghost" onClick={() => setMode("groq")}>
                    ← Về tóm tắt
                  </button>
                  <strong className="ln-mono" title={selectedPath ?? ""}>
                    {selectedPath}
                  </strong>
                  {diff?.truncated && <span>Đã cắt gọn 128KB</span>}
                </div>
                <div className="cp-diff-body ln-mono">
                  {loadingDiff ? (
                    <div className="cp-empty">Đang đọc khác biệt…</div>
                  ) : diff?.binary ? (
                    <div className="cp-empty">File nhị phân (ảnh / dữ liệu), không hiển thị dạng chữ.</div>
                  ) : !diff?.diff ? (
                    <div className="cp-empty">Không có dòng thay đổi để hiển thị.</div>
                  ) : (
                    diff.diff.split("\n").map((line, idx) => (
                      <div key={idx} className={`cp-dline ${lineClass(line)}`}>
                        {line || " "}
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {!err && mode === "timeline" && (
          <div className="cp-tl-wrap">
            {points.length === 0 ? (
              <div className="cp-empty">
                Chưa có mốc nào. Baton tự lưu mốc mỗi khi phiên xong một lượt, hoặc bạn bấm “+ Lưu mốc” ở góc trên.
              </div>
            ) : (
              <>
                <div className="cp-tl-list" role="listbox" aria-label="Danh sách mốc theo lượt">
                  {points.map((p) => {
                    const active = p.pointId === selectedPointId;
                    return (
                      <button
                        key={p.pointId}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`cp-tl-item${active ? " on" : ""}`}
                        onClick={() => setSelectedPointId(p.pointId)}
                      >
                        <span className="cp-tl-dot" />
                        <span className="cp-tl-body">
                          <span className="cp-tl-top">
                            <span className="cp-tl-label" title={p.label}>
                              {p.label}
                            </span>
                            <span className="cp-tl-time">{clockHHMM(p.at)}</span>
                          </span>
                          <span className="cp-tl-meta">
                            <span>{p.trigger === "manual" ? "Lưu tay" : "Tự động"}</span>
                            <span>{p.summary.files} file</span>
                            <span className="cp-add ln-mono">+{p.summary.additions}</span>
                            {p.summary.deletions > 0 && <span className="cp-del ln-mono">-{p.summary.deletions}</span>}
                            {p.groq?.source === "groq" && <span>- Groq</span>}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                {loadingPoint ? (
                  <div className="cp-empty">Đang tải chi tiết mốc…</div>
                ) : pointDetail ? (
                  <>
                    <div className="cp-tl-summary">
                      <span className="cp-label">
                        {summarizingPoint
                          ? "Đang nhờ Groq tóm tắt mốc này…"
                          : pointDetail.groq?.source === "groq"
                            ? "Tóm tắt mốc (Groq - đã lưu)"
                            : "Tóm tắt mốc (0 token)"}
                      </span>
                      <p className="cp-headline" style={{ fontSize: 13 }}>
                        {pointDetail.groq?.headline ?? pointDetail.label}
                      </p>
                      {pointDetail.groq && pointDetail.groq.bullets.length > 0 && (
                        <ul className="cp-bullets">
                          {pointDetail.groq.bullets.map((b, i) => (
                            <li key={i}>{b}</li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {pointDetail.files.length > 0 && (
                      <div className="cp-tl-files">
                        {pointDetail.files.map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            className={`cp-tl-chip ln-mono${f.path === pointFile ? " on" : ""}`}
                            title={f.path}
                            onClick={() => setPointFile(f.path)}
                          >
                            {f.path.split("/").pop() ?? f.path}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="cp-diff-body ln-mono">
                      {!activePointDiff ? (
                        <div className="cp-empty">Chọn một file ở trên để xem chi tiết khác biệt của mốc này.</div>
                      ) : activePointDiff.binary ? (
                        <div className="cp-empty">File nhị phân, không hiển thị dạng chữ.</div>
                      ) : !activePointDiff.diff ? (
                        <div className="cp-empty">Không có dòng thay đổi.</div>
                      ) : (
                        activePointDiff.diff.split("\n").map((line, idx) => (
                          <div key={idx} className={`cp-dline ${lineClass(line)}`}>
                            {line || " "}
                          </div>
                        ))
                      )}
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        )}
      </aside>
    </>
  );
}
