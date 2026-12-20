import { useEffect, useState } from "react";
import type { Session } from "../fixtures/data";
import { reportIssue, type Board } from "../lib/conductorView";
import type { ConductorState } from "../lib/useConductor";
import { AcceptCard } from "./AcceptCards";
import { QuoteScope } from "./SelectionQuote";

const RECENT_HISTORY_LIMIT = 10;

type Group = { head: string; boards: Board[] };
export function ReportStrip({ groups, sessions, conductor, focus, request, reply }: {
  groups: Group[]; sessions: Session[]; conductor: ConductorState; focus: string | null; request: number;
  reply: (owner: string, board: Board, title: string, quote?: {text:string; source:string; at?:string}) => void;
}) {
  const [open, setOpen] = useState<string | null>(focus);
  const [history, setHistory] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  useEffect(() => {
    setOpen(focus);
    if (focus && request) document.getElementById(`report-${focus}`)?.focus();
  }, [focus, request]);
  const entries = groups.flatMap(({head, boards}) => boards.flatMap(board => {
    const current = {owner:head, key:board.head, board};
    const past = (board.skippedHistory ?? []).map((s,i) => ({
      owner:head, key:`${board.head}-skip-${i}`, board:{...board, state:"skipped" as const, items:s.items, updatedAt_ms:s.at}
    }));
    if (board.state === "working" || (board.state === "skipped" && past.length)) return past;
    return [current, ...past];
  }));
  const queue = entries.filter(e => e.board.state === "ready");
  const archived = entries
    .filter(e => e.board.state !== "ready")
    .sort((a, b) => (b.board.updatedAt_ms ?? 0) - (a.board.updatedAt_ms ?? 0));
  const recentArchived = archived.slice(0, RECENT_HISTORY_LIMIT);
  const olderArchived = archived.slice(RECENT_HISTORY_LIMIT);
  if (!entries.length) return <p>Chưa có báo cáo.</p>;
  const row = ({board, key, owner}: typeof entries[number]) => {
    const rows = Object.values(board.items);
    const passed = rows.filter(i => reportIssue(i) === "Đạt").length;
    const source = sessions.find(s => s.uid.replace(/^chat:/,"") === board.head);
    const title = (board.head !== owner ? source?.summary : undefined) || (rows.length === 1 ? rows[0].title : source?.summary) || rows[0]?.title || board.head;
    const ready = passed === rows.length && rows.length > 0;
    const label = board.state === "ready" ? ready ? "Chờ nhận" : "Chưa kiểm đủ" : board.state === "accepted" ? "Đã nhận" : board.state === "returned" ? "Đã trả lại" : "Đã bỏ qua";
    const expanded = open === key;
    return <div key={key} data-report-id={board.head} data-report-state={board.state}>
      <button id={`report-${key}`} className="ln-report-row" type="button" aria-expanded={expanded} aria-controls={`proof-${key}`} onClick={() => setOpen(expanded ? null : key)}>
        <span aria-hidden="true">{expanded ? "▾" : "▸"}</span><b>{title}</b><small>{passed}/{rows.length} mục đạt</small><span className={`ln-badge ${ready ? "good" : "warn"}`}>{label}</span>
      </button>
      <div id={`proof-${key}`} hidden={!expanded}>{expanded && <QuoteScope onQuote={q => reply(owner, board, title, q)}>
        <div data-quote-source={title} data-quote-at={board.updatedAt_ms}>
          <AcceptCard board={board} title={title} headInBaton={!!source}
            onReply={() => reply(owner, board, title)} onDecide={(accept,note) => conductor.decide(board.head,accept,note)}
            onSkip={() => conductor.skip(board.head)} onClose={() => { setOpen(null); document.getElementById(`report-${key}`)?.focus(); }} />
        </div>
      </QuoteScope>}</div>
    </div>;
  };
  return <section className="ln-reports" aria-label="Báo cáo">
    <h2>Báo cáo <small>{queue.length}</small></h2><div>{queue.map(row)}
      {archived.length > 0 && (
        <div className="ln-hist-controls">
          <button type="button" className="ln-link" aria-expanded={history} onClick={() => setHistory(!history)}>
            Lịch sử gần đây ({recentArchived.length})
          </button>
          {olderArchived.length > 0 && (
            <button type="button" className="ln-link" aria-expanded={showArchive} onClick={() => setShowArchive(!showArchive)}>
              Lưu trữ ({olderArchived.length})
            </button>
          )}
        </div>
      )}
      {history && recentArchived.map(row)}
      {showArchive && olderArchived.map(row)}
    </div>
  </section>;
}
