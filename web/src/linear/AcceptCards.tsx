// "Cần bạn quyết định": concise 2-column decision box for incomplete reports (Bản 2),
// keeping the full table toggleable and intact for passed/recipe reports.
import { useState } from "react";
import { cardOf, reportIssue, summarizeBoardIssues, type Board } from "../lib/conductorView";
import "./conductor.css";

const SHOWN = 3;

export function AcceptCard({ board, title, headInBaton, onDecide, onReply, onSkip, onClose }: { board: Board; title: string; headInBaton: boolean; onDecide: (accept: boolean, note?: string) => Promise<void>; onSkip?: () => Promise<void>; onClose?: () => void; onReply?: () => void }) {
  const card = cardOf(board, title);
  const [all, setAll] = useState(true);
  const eligible = card.rows.length > 0 && card.rows.every(r => reportIssue(board.items[r.id]) === "Đạt");
  const isDecisionMode = board.state === "ready" && !eligible;
  const [showRaw, setShowRaw] = useState(false);
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async (accept: boolean, customNote?: string) => {
    if (busy || (accept && !eligible)) return;
    setBusy(true);
    setErr(null);
    try {
      await onDecide(accept, accept ? undefined : (customNote ?? note).trim());
      setReturning(false); setNote("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không gửi được");
    } finally { setBusy(false); }
  };
  const doSkip = async () => {
    if (!onSkip || busy) return;
    setBusy(true); setErr(null);
    try { await onSkip(); } catch (e) { setErr(e instanceof Error ? e.message : "Không bỏ qua được."); } finally { setBusy(false); }
  };
  const more = card.rows.length > SHOWN || card.unverified.length > 1 || card.rows.some((r) => r.proof.length > 0);
  const brief = isDecisionMode ? summarizeBoardIssues(board) : null;

  return (
    <section className={`ln-accept${all ? " expanded" : ""}`} aria-label={`${board.state === "ready" ? "Chờ bạn nhận" : board.state === "skipped" ? "Đã bỏ qua" : board.state === "accepted" ? "Đã nhận" : "Đã trả lại"}: ${card.title}`}>
      {isDecisionMode && brief ? (
        <div className="ln-dec-cols">
          <div className="ln-dec-left">
            <div className="ln-dec-label">Vấn đề cụ thể</div>
            <ul className="ln-issue-list">
              {brief.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <button type="button" className="ln-link-btn" aria-expanded={showRaw} onClick={() => setShowRaw((v) => !v)}>
              {showRaw ? "Ẩn chi tiết gốc ▴" : "Xem chi tiết gốc ▾"}
            </button>
          </div>
          <div className="ln-dec-right">
            <div className="ln-dec-label">Phương án xử lý</div>
            {brief.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={busy || (opt.id === "skip" && !onSkip)}
                className={`ln-choice-btn${opt.primary ? " primary" : ""}`}
                onClick={() => {
                  if (opt.id === "fix") void send(false, opt.note);
                  else if (opt.id === "skip") void doSkip();
                  else setReturning((v) => !v);
                }}
              >
                <span>
                  {opt.label}
                  <small>{opt.desc}</small>
                </span>
                <span aria-hidden="true">→</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {(!isDecisionMode || showRaw) && (
        <>
          <table>
            <thead>
              <tr>
                <th>Mục</th>
                <th>Kết quả</th>
                <th>Bằng chứng</th>
              </tr>
            </thead>
            <tbody>
              {(all ? card.rows : card.rows.slice(0, SHOWN)).map((r) => (
                <tr key={r.id}>
                  <td>{r.title}</td>
                  <td data-label="Kết quả" className={r.ok ? "ok" : "no"}>{reportIssue(board.items[r.id])}</td>
                  <td data-label="Bằng chứng">
                    <div className={all ? "" : "clamp"}>{r.proof}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <footer>
            {card.unverified.length === 0 ? (
              <span>Chưa verify: không có</span>
            ) : all ? (
              <ul>
                {card.unverified.map((u) => (
                  <li key={u}>Chưa verify: {u}</li>
                ))}
              </ul>
            ) : (
              <span>
                Chưa verify: {card.unverified[0]}
                {card.unverified.length > 1 ? ` và ${card.unverified.length - 1} mục khác` : ""}
              </span>
            )}
            {more && (
              <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? "Thu gọn" : `Xem đủ ${card.rows.length} mục`}
              </button>
            )}
          </footer>
        </>
      )}

      {!isDecisionMode && (
        <div className="ln-report-actions">
          {onClose && <button type="button" className="ln-btn sm" onClick={onClose}>Đóng</button>}
          {onReply && <button type="button" className="ln-btn sm" disabled={busy} onClick={onReply}>Trả lời</button>}
          {board.state === "ready" ? (
            <>
              <button type="button" className="ln-btn sm" disabled={busy} aria-expanded={returning} onClick={() => setReturning((v) => !v)}>
                Trả lại
              </button>
              <button type="button" className="ln-btn primary sm" disabled={busy || !eligible} onClick={() => void send(true)}>
                Nhận
              </button>
            </>
          ) : (
            <span className="ln-report-receipt">{board.state === "skipped" ? "Đã bỏ qua" : board.state === "accepted" ? "Đã nhận" : "Đã trả lại"}</span>
          )}
        </div>
      )}

      {returning && (
        <div className="ln-accept-back">
          <textarea className="ln-input" rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Còn thiếu gì?" aria-label="Còn thiếu gì" />
          <button type="button" className="ln-btn sm" disabled={busy || !note.trim()} onClick={() => void send(false)}>
            Gửi trả lại
          </button>
          {!headInBaton && <p>Nhạc trưởng không chạy trong Baton nên ghi chú không tự gửi tới nó.</p>}
        </div>
      )}
      {err && (
        <p className="ln-accept-err" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}
