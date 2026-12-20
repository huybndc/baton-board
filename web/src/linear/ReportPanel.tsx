import { useEffect, useRef, useState, type ReactNode } from "react";
import { fetchJson } from "../lib/batonApi";
import { Glyph } from "./Glyph";
import { daysLeft, reportGroups, reportSource, reportText, reportTime, type SessionReport } from "./sessionReports";
import "./reportPanel.css";

const tabs = ["Nghiệm thu", "Phiên", "Lưu trữ"] as const;
type Tab = typeof tabs[number];
const api = "/api/session-reports";

export function ReportPanel({children}: {children: ReactNode}) {
  const [tab,setTab] = useState<Tab>("Nghiệm thu");
  return <div className="orca-reports" data-reading={tab !== "Nghiệm thu"}>
    <div className="sr-tabs" role="group" aria-label="Loại báo cáo">
      {tabs.map(name => <button key={name} type="button" aria-pressed={tab === name}
        onClick={() => setTab(name)}>{name}</button>)}
    </div>
    <div hidden={tab !== "Nghiệm thu"}>{children}</div>
    {tab !== "Nghiệm thu" && <Reports key={tab} archive={tab === "Lưu trữ"} onDone={() => setTab("Lưu trữ")} />}
  </div>;
}

function Expiry({done}: {done:string}) {
  return <span className="sr-expiry"><Glyph name="Clock3"/>còn {daysLeft(done)} ngày</span>;
}

function Stamp({row}: {row: SessionReport}) {
  return <span className="sr-stamp"><span><b>{row.project}</b> - {reportSource(row)}</span>
    <time dateTime={row.created}>{reportTime(row.created)}</time></span>;
}

function Reports({archive,onDone}: {archive:boolean; onDone:()=>void}) {
  const [rows,setRows] = useState<SessionReport[]>();
  const [active,setActive] = useState<SessionReport>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const lastPath = useRef("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    fetchJson<SessionReport[]>(api + (archive ? "?archive=1" : ""), {signal:controller.signal})
      .then(setRows).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { mounted.current = false; controller.abort(); };
  }, [archive]);

  useEffect(() => {
    if (active) reader.current?.focus({preventScroll:true});
    else if (lastPath.current) {
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>(".sr-row");
      Array.from(buttons ?? []).find(button => button.value === lastPath.current)?.focus();
    }
  }, [active]);

  async function act(action:"open"|"done", row:SessionReport) {
    setBusy(true);
    setError("");
    try {
      const result = await fetchJson<SessionReport>(api + "/" + action, {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({path:row.path})
      });
      if (!mounted.current) return;
      if (action === "done") return onDone();
      setRows(current => current?.map(r => r.path === row.path ? result : r));
      setActive(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không đọc được báo cáo.");
    } finally { setBusy(false); }
  }

  return <>
    {error && <div role="alert" className="sr-error">{error}</div>}
    <div className="sr-flow">
      <div className="sr-list" ref={list}>
        <div className="sr-scroll">
          {archive && <p className="sr-hint">Baton tự xoá báo cáo 7 ngày sau khi bạn bấm Xong.</p>}
          {!rows && !error && <p className="sr-hint">Đang tải báo cáo…</p>}
          {rows?.length === 0 && <p className="sr-hint">{archive ? "Chưa có báo cáo lưu trữ." : "Bạn đã xem và lưu hết báo cáo."}</p>}
          {reportGroups(rows ?? [],archive).map(group => <div key={group.label}>
            {group.label && <h3 className={group.rows[0].pendingNotes ? "sr-yellow" : ""}>{group.label} - {group.rows.length}</h3>}
            {group.rows.map(row => <button key={row.path} type="button" className="sr-row" disabled={busy}
              aria-pressed={active?.path === row.path} data-pending={!archive && !!row.pendingNotes}
              data-fresh={!archive && !row.seen} value={row.path} onClick={() => { lastPath.current=row.path; void act("open",row); }}>
              <strong>{row.title}</strong><Stamp row={row}/>
              {archive ? <Expiry done={row.done}/> : row.pendingNotes > 0 &&
                <span className="sr-preview">{reportText(row).pending[0] || `Còn ${row.pendingNotes} ghi chú chưa xử lý`}</span>}
            </button>)}
          </div>)}
        </div>
        {!archive && <p className="sr-hint">Baton không tự xoá báo cáo chưa xem.</p>}
      </div>
      {active && <div key={active.path} className="sr-reader" ref={reader} tabIndex={-1}>
        <div className="sr-tools">
          <button type="button" disabled={busy} onClick={() => { setActive(undefined); setError(""); }}>
            <Glyph name="ChevronDown"/>Thu gọn</button>
          {archive ? <Expiry done={active.done}/> :
            <button type="button" className="sr-done" disabled={busy} onClick={() => act("done",active)}>
              <span aria-hidden="true">✓</span> Xong</button>}
        </div>
        <Detail row={active}/>
      </div>}
    </div>
  </>;
}

function Detail({row}: {row:SessionReport}) {
  const {body,pending} = reportText(row);
  const minor = [["checked","Đã tự kiểm"],["note","Lưu ý"],["cleanup","Dọn dẹp"]] as const;
  return <div className="sr-scroll">
    <Stamp row={row}/><h2>{row.title}</h2>
    <section className="sr-result"><b>Kết quả</b><p>{body.result}</p></section>
    <section className="sr-wait" data-pending={row.pendingNotes > 0}>
      <b>Chờ Huy</b><p>{body.waiting}</p>
      {pending.map((line,i) => <p key={i} className="sr-yellow">{line}</p>)}
    </section>
    {minor.some(([key]) => body[key]) && <dl>{minor.map(([key,label]) => body[key] &&
      <div key={key}><dt>{label}</dt><dd>{body[key]}</dd></div>)}</dl>}
  </div>;
}
