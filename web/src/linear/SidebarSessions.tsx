import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { agents, type Session } from "../fixtures/data";
import { useLive } from "../lib/liveStore";
import { detailPath } from "../lib/detailTabs";
import { handoffLabel, handoffSource } from "../lib/handoff";
import { headMascot, postBox, presenceLabels } from "../lib/mailbox";
import { headFolder, inside, sidebarProject as project, type HeadBand } from "../lib/mindMap";
import { formatHeadLine, sessionId } from "../lib/opener";
import { openedFor, statusMeta } from "../lib/sessionGroups";
import { sessionLabel } from "../lib/sessionLabel";
import { DEFAULT_MAX_PINS, SORT_MODE_LABELS, reorderOnDrop, togglePin, type SortMode } from "../lib/sessionOrder";
import { AgentMark, Mascot } from "../components/ui";
import { useLinearShell } from "./LinearShell";
import { NameGroupModal, type NameTarget } from "./NameGroupModal";
import { RetireHead } from "./RetireHead";
import { closeSession } from "../lib/batonApi";
import { Glyph } from "./Glyph";
import { sidebarStatus } from "./sidebarStatus";
import "./conductor.css";

const filters = {
  "Tất cả": (_: Session) => true,
  "Cần chú ý": (s: Session) => s.status === "review" || s.status === "error",
  "Đang chạy": (s: Session) => s.status === "running",
  "Hết quota": (s: Session) => s.status === "quota",
  "Đã xong": (s: Session) => s.status === "idle",
};
const collapseKey = "baton:collapsed-projects";
function readCollapsed(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(collapseKey) ?? "[]");
    return Array.isArray(ids) ? ids : [];
  } catch { return []; }
}

export function SidebarSessions() {
  const { sessions, pinnedOrder, setSessionOrder, refresh, connection } = useLive();
  const { workspace, sessionKey, openSessionMenu, sortMode, setSortMode, openNewSession } = useLinearShell();
  const { heads, sorted, boxes, reportCounts, reportTargets, selected, reload } = workspace;
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("Tất cả");
  const [scope, setScope] = useState("all");
  const [closed, setClosed] = useState(readCollapsed);
  const [drag, setDrag] = useState("");
  const [over, setOver] = useState("");
  const [naming, setNaming] = useState<NameTarget | null>(null);
  const live = connection.kind === "live";
  const current = pathname === "/" ? workspace.selectedHead?.brain?.uid
    : pathname === "/approvals" ? new URLSearchParams(search).get("uid") ?? sessions.find(filters["Cần chú ý"])?.uid
    : pathname.startsWith("/chat/") ? "chat:" + decodeURIComponent(pathname.slice(6))
    : pathname.startsWith("/session/") ? decodeURIComponent(pathname.slice(9)) : null;
  const choose = (id: string, report?: string) => {
    const params = new URLSearchParams({ head: id });
    if (report) params.set("report", report);
    navigate("/?" + params);
  };
  const match = (s: Session) => filters[filter](s) && [s.summary, s.dir, project(s), agents[s.agent].name, s.model, s.accountLabel, ...s.lines]
    .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const scopeId = scope === "loose" || heads.some(h => h.id === scope) ? scope : "all";
  const branches = new Map<string, { heads: HeadBand[]; loose: Session[] }>();
  function branch(key: string) {
    if (!branches.has(key)) branches.set(key, { heads: [], loose: [] });
    return branches.get(key)!;
  }
  const members = (h: HeadBand) => sorted.filter(s => inside(s, h.id, sessions));
  for (const h of heads) {
    if (scopeId !== "all" && scopeId !== h.id) continue;
    const children = members(h);
    if (!(h.brain && match(h.brain)) && !children.some(match) &&
        (filter !== "Tất cả" || !h.title.toLowerCase().includes(query.trim().toLowerCase()))) continue;
    branch(headFolder(h.brain, children)).heads.push(h);
  }
  for (const s of sorted) {
    if (!match(s) || (scopeId !== "all" && scopeId !== "loose")) continue;
    if (!heads.some(h => h.id === sessionId(s.uid) || inside(s, h.id, sessions))) branch(project(s)).loose.push(s);
  }
  const toggle = (name: string) => {
    const next = closed.includes(name) ? closed.filter(k => k !== name) : [...closed, name];
    setClosed(next);
    try { localStorage.setItem(collapseKey, JSON.stringify(next)); } catch { /* memory only */ }
  };
  const row = (s: Session | null, head?: HeadBand) => {
    if (!s && !head) return null;
    const box = head && boxes[head.id];
    const agent = head ? headMascot(head, sessions, box) : s!.agent;
    const id = s?.uid ?? head!.id;
    const title = box?.name || (s ? sessionLabel(s, agents[agent].name).task : head!.title);
    const age = s ? openedFor(s.createdAt_ms) : null;
    const note = head && handoffSource(head.brain, sessions, boxes[head.brain?.openedBy?.sessionId ?? ""]);
    const transferred = s && handoffLabel(s, sessions);
    const pinned = pinnedOrder.includes(id);
    const active = current === id || (s?.terminalId && current === s.terminalId) || (head && selected === head.id && pathname === "/");
    const reports = head ? reportCounts[head.id] : 0;
    const state = sidebarStatus(s?.status, head, box?.presence, reports);
    const status = !s && state === "idle" ? presenceLabels.offline : statusMeta(s ?? { status: state }).text;
    const open = () => {
      if (head) choose(head.id, reportTargets[head.id]);
      else if (s?.status === "review" && (s.terminalId || !id.startsWith("chat:"))) navigate("/approvals?uid=" + encodeURIComponent(id));
      else navigate(detailPath(id));
    };
    return <div key={id} className={`orca-row${active ? " active" : ""}${pinned ? " pinned" : ""}${over === id ? " over" : ""}`}
      draggable={!!s} onDragStart={e => { setDrag(id); e.dataTransfer.setData("text/plain", id); }}
      onDragOver={e => { if (drag && s) { e.preventDefault(); setOver(id); } }}
      onDragEnd={() => { setDrag(""); setOver(""); }}
      onDrop={e => {
        e.preventDefault();
        if (drag && s && drag !== id) void setSessionOrder(reorderOnDrop(sorted.map(v => v.uid), pinnedOrder, drag, id, DEFAULT_MAX_PINS));
      }}
      onContextMenu={s ? e => openSessionMenu(e, id) : undefined}>
      <button className={`ln-side-sess${head ? " ln-mail-preview" : ""}`} onClick={open}
        aria-pressed={!!active} onKeyDown={s ? e => sessionKey(e, id) : undefined}
        title={[title, agents[agent].name, !s && "Nhạc trưởng", status, s?.rawCwd, box?.preview, s?.lines.at(-1), s && "A lưu trữ - D đóng"].filter(Boolean).join(" - ")}>
        <Mascot agent={agent} status={s?.status ?? "idle"} lead={!!head} size={24} fallback={<AgentMark id={agent} />} />
        <span className="orca-task">
          <i className="orca-status" data-status={state} role="img" aria-label={status} />
          <span>{title}</span>
          <small>{s?.model ? <code>{s.model}</code> : agents[agent].name}
            {s && !["idle", "running"].includes(s.status) && <em>{s.status === "review" ? "Chờ bạn" : status}</em>}
          </small>
          {!!reports && <small className="ln-report-chip">{reports} báo cáo chờ nhận</small>}
          {(note || transferred) && <small className="ln-handoff-note">{note ? "Bàn giao từ " + note : transferred}</small>}
        </span>
        <span className="orca-time">{s?.background ? s.since : s?.stalled ? status : state === "running" ? null : age}</span>
      </button>
      {s && <div className="orca-tools">
        <button aria-label={pinned ? "Bỏ ghim" : "Ghim lên đầu"} onClick={() => void setSessionOrder(togglePin(id, pinnedOrder, DEFAULT_MAX_PINS))}><Glyph name="Pin" /></button>
        <button aria-label={"Thao tác phiên " + title} onClick={e => openSessionMenu(e, id)}><Glyph name="Ellipsis" /></button>
      </div>}
    </div>;
  };
  return <div className="orca-tree" data-slot="sidebar-sessions" aria-label="Phiên đang mở">
    <div className="orca-search"><Glyph name="Search" />
      <input type="search" aria-label="Lọc phiên" placeholder="Tìm phiên hoặc dự án" value={query} onChange={e => setQuery(e.target.value)} />
      <button aria-label="Lọc và sắp xếp phiên" popoverTarget="tree-filter"><Glyph name="ListFilter" /></button>
      <div popover="auto" id="tree-filter" className="orca-pop">
        {(Object.keys(filters) as (keyof typeof filters)[]).map(k => <button key={k} aria-pressed={filter === k} popoverTarget="tree-filter" popoverTargetAction="hide" onClick={() => setFilter(k)}>{k} ({sorted.filter(filters[k]).length})</button>)}
        <select aria-label="Thứ tự phiên" value={sortMode} onChange={e => setSortMode(e.target.value as SortMode)}>
          {Object.entries(SORT_MODE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
    </div>
    <div className="orca-scope">
      <button popoverTarget="tree-scope">{filter !== "Tất cả" ? filter : scopeId === "loose" ? "Phiên lẻ" : heads.find(h => h.id === scopeId)?.title ?? "Tất cả phiên"}<Glyph name="ChevronDown" /></button>
      <button aria-label="Mở phiên mới" onClick={() => openNewSession()}><Glyph name="Plus" /></button>
      <div popover="auto" id="tree-scope" className="orca-pop">
        {["all", ...heads.map(h => h.id), "loose"].map(id => <button key={id} popoverTarget="tree-scope" popoverTargetAction="hide"
          onClick={() => { setScope(id); setQuery(""); setFilter("Tất cả"); choose(id); }}>
          {id === "all" ? "Tất cả phiên" : id === "loose" ? "Phiên lẻ" : heads.find(h => h.id === id)?.title}</button>)}
      </div>
    </div>
    <div className="orca-branches">
      {!branches.size && <p>{sessions.length ? "Không tìm thấy phiên" : "Chưa có phiên nào."}</p>}
      {[...branches].map(([name, group], i) => {
        const open = !!query || !closed.includes(name);
        const count = group.loose.length + group.heads.reduce((n, h) => n + members(h).filter(match).length + Number(!!h.brain), 0);
        const owner = group.loose.filter(s => !s.openedBy);
        return <div key={name} className="orca-branch">
          <div className="orca-folder">
            <button aria-expanded={open} onClick={() => toggle(name)}><Glyph name="ChevronDown" /><Glyph name="FolderOpen" /><b>{name}</b>{count}</button>
            {group.heads.length ? <button popoverTarget={"manage-" + i} aria-label="Quản lý nhạc trưởng"><Glyph name="Ellipsis" /></button>
              : !!owner.length && <button aria-label="Ghi người mở" disabled={!live} onClick={() => setNaming({ members: owner, title: "", previous: null })}><Glyph name="UserRoundCheck" /></button>}
            <div popover="auto" id={"manage-" + i} className="orca-pop orca-manage">
              {group.heads.map(h => <div key={h.id}>
                <b>{boxes[h.id]?.name ?? h.title}</b>
                <p>{formatHeadLine(h.brain ? "Trong Baton" : "App desktop", h.sessionCount, h.running, h.brain)}</p>
                <button disabled={!live} popoverTarget={"manage-" + i} popoverTargetAction="hide" onClick={() => setNaming({
                  headId: h.id, title: boxes[h.id]?.name ?? h.title, mascot: headMascot(h, sessions, boxes[h.id]),
                  members: sessions.filter(s => s.openedBy?.sessionId === h.id), previous: sessions.find(s => s.openedBy?.sessionId === h.id)?.openedBy ?? {agent: h.brain?.agent ?? "Huy", sessionId: h.id},
                })}>Đổi tên</button>
                <RetireHead id={h.id} brain={h.brain} sessionCount={h.sessionCount} onRetire={live ? async (id, brain) => {
                  if (brain) await closeSession(brain.uid);
                  await postBox(id, "retire", {}); reload(); await refresh(); choose("all");
                } : undefined} />
                {h.brain && <button popoverTarget={"manage-" + i} popoverTargetAction="hide" onClick={() => navigate(detailPath(h.brain!.uid))}>Chi tiết phiên</button>}
                {h.brain && !h.brain.uid.startsWith("chat:") && <button popoverTarget={"manage-" + i} popoverTargetAction="hide" onClick={() => navigate(detailPath(h.brain!.uid, "terminal"))}>Terminal</button>}
              </div>)}
            </div>
          </div>
          {open && <>
            {group.heads.map(h => <div key={h.id}>{row(h.brain, h)}
              <div className="orca-children">{members(h).filter(match).map(s => row(s))}</div>
            </div>)}
            {group.loose.map(s => row(s))}
          </>}
        </div>;
      })}
    </div>
    {naming && <NameGroupModal target={naming} onClose={() => setNaming(null)} onDone={() => { setNaming(null); reload(); void refresh(); }} />}
  </div>;
}
