import { useLocation } from "react-router-dom";
import { QuoteScope } from "./SelectionQuote";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { agents, type Session } from "../fixtures/data";
import { Dot } from "../components/ui";
import { fetchTranscriptPage, sendTerminalReply, type TranscriptRow } from "../lib/batonApi";
import { CHAT_UID, sendChat, useChat } from "../lib/chatApi";
import { statusMeta } from "../lib/sessionGroups";
import { mailboxMenu } from "../lib/mailboxMenu";
import { clampMenuPosition } from "../lib/sessionMenu";

import { MailComposer } from "./MailComposer";

export interface MailReturn {
  head: string;
  tabs: string[];
  reading: string | null;
  draft: string;
}

function ChatChild({ session, open }: { session: Session; open: () => void }) {
  const id = session.uid.slice(CHAT_UID.length);
  const { view, error, meta } = useChat(id);
  const messages = view.items.flatMap(item => item.k === "user" || item.k === "text" ? [{ mine: item.k === "user", text: item.text, at: item.at }] : []);
  if (view.live) messages.push({ mine: false, text: view.live, at: undefined });
  const busy = view.state === "working" || view.state === "waiting";
  return <ChildPreview session={session} open={open}
    composer={<MailComposer recipient={session.uid} label={`Nhắn cho ${session.summary}`} enabled={!!meta && !busy}
      note={busy ? "Phiên đang bận. Bạn có thể soạn tin trước." : undefined}
      deliver={async (text, images) => { await sendChat(id, text, images); }} />}>
    <Messages source={session.summary} messages={messages} agent={agents[session.agent].name} empty={error ?? (meta ? "Chưa có tin nhắn" : "Đang đọc tin nhắn…")} />
  </ChildPreview>;
}

function Messages({ messages, agent, empty, source }: { messages: { mine: boolean; text: string; at?: number | string | null }[]; agent: string; empty: string; source: string }) {
  return <>{messages.length ? messages.map((m, i) => <div key={i} data-quote-source={source} data-quote-at={m.at ?? undefined} className={`ln-mail-msg ${m.mine ? "huy" : "head"}`}>
    <small>{m.mine ? "Người gửi" : agent}</small><div>{m.text}</div>
  </div>) : <small>{empty}</small>}</>;
}

function TerminalPreview({ session, live }: { session: Session; live: boolean }) {
  const [rows, setRows] = useState<(TranscriptRow & { at?: string | null })[]>([]);
  const [pending, setPending] = useState(live);
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        if (document.hidden) return;
        const { view } = await fetchTranscriptPage(session.uid, session.rawCwd);
        if (!cancelled) setRows(view.status === "ok" ? view.turns.flatMap(t => t.rows.map(row => ({ ...row, at: t.at }))).filter(r => r.kind === "user" || r.kind === "assistant") : []);
      } catch { /* The session snapshot below also works for terminals without a transcript. */ }
      finally {
        if (!cancelled) { setPending(false); timer = setTimeout(read, 5000); }
      }
    }
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [live, session.uid, session.rawCwd]);
  const messages = rows.map(row => ({ mine: row.kind === "user", text: row.text, at: row.at }));
  if (!messages.length && session.lines.length) messages.push({mine:false, text:session.lines.join("\n"),at:undefined});
  return <Messages source={session.summary} messages={messages} agent={agents[session.agent].name} empty={pending ? "Đang đọc tin nhắn…" : "Chưa có tin nhắn"} />;
}

function ChildPreview({ session, open, children, composer }: {
  session: Session; open: () => void; children: ReactNode; composer: ReactNode;
}) {
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const node = end.current;
    if (!node) return;
    const observer = new ResizeObserver(() => { if (follow.current && node.parentElement) node.parentElement.scrollTop = node.parentElement.scrollHeight; });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return <QuoteScope><div className="ln-mail-status ln-child-status"><span><Dot status={session.status} background={session.background} /> {statusMeta(session).text}</span>
    <button className="ln-btn sm" onClick={open}>Mở chi tiết ↗</button></div>
    <div className="ln-mail-log" onScroll={e => { const n = e.currentTarget; follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 48; }}>
      <div ref={end} className="ln-mail-messages">{children}</div>
    </div>
    {composer}</QuoteScope>;
}

interface MenuTarget { uid: string; list: boolean; x: number; y: number; anchor: HTMLElement }
function ChildMenu({ target, items, dismiss }: { target: MenuTarget; items: { label: string; run: () => void; disabled?: boolean }[]; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    const pos = clampMenuPosition(target.x, target.y, node.getBoundingClientRect(), {width:innerWidth,height:innerHeight});
    node.style.left = pos.left + "px"; node.style.top = pos.top + "px";
    node.focus({preventScroll:true});
  }, [target]);
  useEffect(() => {
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) dismiss(); };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => { window.removeEventListener("pointerdown", outside); window.removeEventListener("resize", dismiss); window.removeEventListener("blur", dismiss); };
  }, [dismiss]);
  return <div className="ln-ctx-menu ln-mail-menu" role="menu" aria-label={target.anchor.textContent ?? "Phiên con"} tabIndex={-1} ref={ref}
    onContextMenu={e => e.preventDefault()} onKeyDown={e => {
      if (e.key === "Escape" || e.key === "Tab") { target.anchor.focus(); dismiss(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(i < 0 ? (e.key === "ArrowDown" ? 0 : buttons.length-1) : (i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length)].focus();
    }}>
    {items.map(item => <button key={item.label} className="ln-ctx-item" role="menuitem" disabled={item.disabled} onClick={() => { dismiss(); item.run(); }}>{item.label}</button>)}
  </div>;
}

// The overview unmounts a mailbox whenever another folder is selected.
const groupViews = new Map<string, Pick<MailReturn, "tabs" | "reading">>();

export function MailboxTabs({ headId, sessions, initial, live, onDetail, children, focusHead, onHeadShown }: {
  headId: string; sessions: Session[]; initial?: MailReturn; live: boolean; focusHead?: string; onHeadShown?: () => void;
  onDetail: (s: Session, tabs: string[], reading: string | null) => void; children: ReactNode;
}) {
  const [order, setOrder] = useState(() => initial?.tabs ?? groupViews.get(headId)?.tabs ?? []);
  const [reading, setReading] = useState<string | null>(() => focusHead ? null : (initial ?? groupViews.get(headId))?.reading ?? null);
  useLayoutEffect(() => { groupViews.set(headId, { tabs: order, reading }); }, [headId, order, reading]);
  useLayoutEffect(() => { if (focusHead) setReading(null); }, [focusHead]);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const dragged = useRef<string | null>(null);
  const tabs = order.flatMap(id => sessions.find(s => s.uid === id) ?? []);
  const ids = tabs.map(s => s.uid);
  const active = tabs.find(s => s.uid === reading);
  useLayoutEffect(() => { if (focusHead && !active) onHeadShown?.(); }, [focusHead, active?.uid]);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest", inline:"nearest"});
  }, [reading]);
  const target = sessions.find(s => s.uid === menu?.uid);
  function quick(id: string) {
    if (!ids.includes(id)) setOrder([...ids, id]);
    setReading(id);
  }
  const { search, key } = useLocation();
  const preview = new URLSearchParams(search).get("preview");
  useEffect(() => {
    if (preview && sessions.some(s => s.uid === preview)) quick(preview);
    else if (!initial?.reading) setReading(null);
  }, [key, preview]);
  function openMenu(e: MouseEvent<HTMLElement>, s: Session, list: boolean) {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu({uid:s.uid, list, x:e.clientX || rect.left, y:e.clientY || rect.bottom, anchor:e.currentTarget});
  }
  function close(id: string) {
    const remaining = ids.filter(uid => uid !== id);
    setOrder(remaining);
    if (reading === id) setReading(remaining[Math.min(ids.indexOf(id), remaining.length-1)] ?? null);
  }
  function drop(id: string) {
    const moving = dragged.current;
    dragged.current = null;
    if (!moving || moving === id || !ids.includes(moving)) return;
    const next = ids.filter(uid => uid !== moving);
    next.splice(ids.indexOf(id), 0, moving);
    setOrder(next);
  }
  const items = target && menu ? mailboxMenu(menu.list ? "list" : "tab", target.uid, ids, active?.uid ?? null).map(item => ({
    ...item,
    run: () => {
      switch (item.action) {
        case "quick": quick(target.uid); break;
        case "detail":
          setReading(item.returnTab);
          onDetail(target, ids, item.returnTab);
          break;
        case "close": close(target.uid); break;
        case "closeOthers":
          setOrder([target.uid]);
          if (active) setReading(target.uid);
          break;
      }
    },
  })) : [];
  return <div className="ln-mail-body">
    <div className="ln-mail-chat">
      <div hidden={!tabs.length} ref={strip} role="tablist" aria-label="Hộp thư và phiên xem nhanh" className="ln-mail-tabs">
        <button role="tab" aria-selected={!active} onClick={() => setReading(null)}>Nhạc trưởng</button>
        {tabs.map(s => <span key={s.uid} className="ln-mail-tab" draggable onDragStart={e => { dragged.current = s.uid; e.dataTransfer.setData("text/plain",s.uid); e.dataTransfer.effectAllowed = "move"; }}
          onDragEnd={() => { dragged.current = null; }} onDragOver={e => { if (dragged.current) e.preventDefault(); }} onDrop={e => { e.preventDefault(); drop(s.uid); }}
          onContextMenu={e => openMenu(e, s, false)}>
          <button role="tab" title={s.summary} aria-selected={s.uid === active?.uid} aria-haspopup="menu" onClick={() => quick(s.uid)}>{s.summary}</button>
          <button aria-label={`Đóng tab ${s.summary}`} onClick={() => close(s.uid)}>×</button>
        </span>)}
      </div>
      <div className="ln-mail-chat ln-mail-panel" role="tabpanel" aria-label="Nhạc trưởng" hidden={!!active}>{children}</div>
      {active && <div className="ln-mail-chat ln-mail-panel" role="tabpanel" aria-label={active.summary}>
        {live && active.uid.startsWith(CHAT_UID)
          ? <ChatChild key={active.uid} session={active} open={() => onDetail(active, ids, active.uid)} />
          : <ChildPreview key={active.uid} session={active} open={() => onDetail(active, ids, active.uid)}
              composer={<MailComposer recipient={active.uid} label={`Nhắn cho ${active.summary}`}
                enabled={live && active.status !== "interrupted"}
                note={active.status === "interrupted" ? "Phiên đã ngắt kết nối." : undefined}
                deliver={(text, images) => sendTerminalReply(active.uid, { text, images, messageOnly: true })} />}>
              <TerminalPreview session={active} live={live} />
            </ChildPreview>}
      </div>}
    </div>
    {target && menu && <ChildMenu target={menu} items={items} dismiss={() => setMenu(null)} />}
  </div>;
}
