import { QuoteScope } from "./SelectionQuote";
import { WorkSteps, MessageActions, ViewMode } from "./Conversation";
import { LinearZoom } from "./LinearZoom";
import { Glyph } from "./Glyph";
import { formatHeadLine } from "../lib/opener";
import { sessionLabel } from "../lib/sessionLabel";
import { sendTerminalReply } from "../lib/batonApi";
import { useNavigate } from "react-router-dom";
import { chatTerminal } from "../lib/openChatTerminal";
import { splitImageNote, uploadUrl } from "../lib/chatImages";
import { ImageViewer } from "./ImageViewer";
import { agents, normalizeAgentId } from "../fixtures/data";
import { conductorName, handoffSource } from "../lib/handoff";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AgentMark, Mascot } from "../components/ui";
import type { Session } from "../fixtures/data";
import { answerPlanApi } from "../lib/batonApi";
import { headMascot, postBox, presenceLabels, type Mail, type Box } from "../lib/mailbox";
import { type HeadMessage } from "../lib/headHistory";
import { inside, type HeadBand } from "../lib/mindMap";
import { statusMeta, type Decision } from "../lib/sessionGroups";
import { mailDraft } from "../lib/mailDraft";
import { MessageBody } from "./MessageBody";
import { MailComposer } from "./MailComposer";
import { PlanQuestions } from "./PlanQuestions";
import { RetireHead, type RetireHandler } from "./RetireHead";
import { MailboxTabs, type MailReturn } from "./MailboxTabs";
import "./mailbox.css";

const time = (at: number) => new Date(at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
function HeadIdentity({ h, box, sessions }: { h: HeadBand; box?: Box; sessions: Session[] }) {
  const agent = headMascot(h, sessions, box);
  const name = box?.name ?? (h.brain ? sessionLabel(h.brain, agents[agent].name).task : h.title);
  return <><Mascot agent={agent} status={h.brain?.status ?? "idle"} lead size={28} fallback={<AgentMark id={agent} />} />
    <strong className="truncate" title={name}>{name}</strong>
    <b data-account={agent}>{h.brain?.accountId ? conductorName(h.brain) : agents[agent].name}</b></>;
}
function Presence({ box, h }: { box?: Box; h: HeadBand }) {
  if (h.brain && (h.brain.stalled || h.brain.status === "quota")) {
    return <span className="ln-mail-pres">{statusMeta(h.brain).text}</span>;
  }
  const state = h.brain && h.brain.status !== "interrupted" ? "listen" : box?.presence;
  return <span className={`ln-mail-pres ${state ?? ""}`}>{state ? presenceLabels[state] : "Đang đọc hộp thư…"}</span>;
}

export function HeadMailbox({ head, history, reply, placeholder, recordSent, sessions, box, previousBox, asks, tone, onName, onRetire, onOpen, refresh, reload, live, initial, replyRequest, reportRequest }: {
  history: HeadMessage[]; reply?: HeadMessage; placeholder: string; recordSent: (head: string, message: Mail) => void;
  reportRequest?: string;
  replyRequest?: {owner: string; title: string; seq: number};
  head: HeadBand; sessions: Session[]; box?: Box; previousBox?: Box; asks: Decision[]; tone: number; live: boolean;
  initial?: MailReturn; onName: () => void; onRetire: RetireHandler; onOpen: (s: Session) => void; refresh: (scope?: "sessions") => Promise<void>; reload: () => void;
}) {
  const recipient = "head:" + head.id;
  const navigate = useNavigate();
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const [navError, setNavError] = useState("");
  const [terminal, setTerminal] = useState(false);
  const from = handoffSource(head.brain, sessions, previousBox);
  const openHead = async (terminal: boolean) => {
    const brain = head.brain;
    if (!brain) return;
    setNavError("");
    const url = `/session/${encodeURIComponent(brain.uid)}?tab=${terminal ? "terminal" : "chat"}`;
    try {
      if (terminal && brain.uid.startsWith("chat:")) {
        const agent = normalizeAgentId(brain.agent);
        if (agent === "shell" || !brain.rawCwd) throw new Error("Không xác định được agent hoặc thư mục của phiên.");
        const target = await chatTerminal(head.id, refresh, brain.terminalId);
        navigate(target);
      } else navigate(url);
    } catch (error) { setNavError(error instanceof Error ? error.message : "Không mở được Terminal."); }
  };
  const log = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const composer = useRef<HTMLDivElement>(null);
  const direct = !!head.brain && head.brain.status !== "interrupted";
  const attachLog = useCallback((node: HTMLDivElement | null) => {
    log.current = node;
    if (node) { nearEnd.current = true; node.scrollTop = node.scrollHeight; }
  }, []);
  const latest = history.at(-1);
  useLayoutEffect(() => {
    if (nearEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [history.length, latest?.id, latest?.text, reply?.text, placeholder, asks.length]);
  const focusComposer = () => composer.current?.querySelector("textarea")?.focus();
  useLayoutEffect(() => {
    if (replyRequest?.owner === head.id) focusComposer();
  }, [head.id, replyRequest]);
  return <QuoteScope><section className="ln-card ln-mail-thread" data-tone={tone} aria-label={box?.name ?? head.title}>
    <header className="orca-sub">
      <HeadIdentity h={head} box={box} sessions={sessions} />
      <span className="orca-presence">Nhạc trưởng - <Presence box={box} h={head} /></span>
      {box && box.pending > 0 && <span>{box.pending} tin chưa đọc</span>}
      <div className="ml-auto flex items-center gap-2">
        {head.brain && <>
          <button className="orca-detail ln-cchip-head" onClick={() => void openHead(false)}>
            <Glyph name="ArrowUpRight" />Chi tiết phiên<span className="sr-only"> - {head.title}</span>
          </button>
          <ViewMode terminal={terminal} disabled={!live} change={v => {
            if (v && head.brain?.uid.startsWith("chat:")) void openHead(true);
            else setTerminal(v);
          }} />
        </>}
        <button popoverTarget="head-actions" aria-label="Đổi tên hoặc cho nghỉ"><Glyph name="Ellipsis" /></button>
        <div className="orca-pop orca-manage" id="head-actions" popover="auto">
          <strong>{box?.name ?? head.title}</strong>
          <p>{formatHeadLine(head.brain ? "Trong Baton" : "App desktop", head.sessionCount, head.running, head.brain)}</p>
          {from && <p className="ln-handoff-note">Bàn giao từ {from}</p>}
          <button type="button" popoverTarget="head-actions" popoverTargetAction="hide" onClick={onName} disabled={!live}>Đổi tên</button>
          <RetireHead id={head.id} brain={head.brain} sessionCount={head.sessionCount} onRetire={live ? onRetire : undefined} />
          {head.brain && <>
            <button onClick={() => void openHead(false)}>Chi tiết phiên</button>
            <button onClick={() => void openHead(true)}>Terminal</button>
          </>}
        </div>
      </div>
    </header>
    {navError && <p role="alert">{navError}</p>}
    {terminal && head.brain ? <LinearZoom embedded={head.brain.uid} /> : <MailboxTabs headId={head.id} sessions={sessions.filter(s => inside(s, head.id, sessions))} live={live} initial={initial} focusHead={reportRequest ?? (replyRequest?.owner === head.id ? String(replyRequest.seq) : undefined)} onHeadShown={reportRequest ? undefined : focusComposer}
      onDetail={(s, tabs, reading) => {
        // Attach the return point to this overview entry before pushing the detail route.
        const mailbox: MailReturn = { head: head.id, tabs, reading, draft: mailDraft(recipient, initial?.draft).snapshot().text };
        window.history.replaceState({ ...window.history.state, mailbox }, "");
        onOpen(s);
      }}>
        <div ref={attachLog} className="ln-mail-log" onScroll={() => { const el = log.current!; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
          <div className="ln-mail-messages orca-flow">
            {history.map(message => {
              const {text, images} = splitImageNote(message.text);
              const isReply = message.id === reply?.id;
              return <div className={`ln-mail-msg ${message.author}${isReply ? " ln-head-reply" : ""}`} data-quote-source={box?.name ?? head.title} data-quote-at={message.at} key={message.id} title={message.at ? time(message.at) : undefined}>
                {message.steps?.length ? <WorkSteps steps={message.steps} /> : null}
                {message.author === "head" ? <div className="orca-answer"><MessageBody text={text} bold /></div> : <div className="orca-mine">{text}</div>}
                {images.map((name,i) => <button key={i} type="button" className="ch-atimg" title="Bấm để phóng to" onClick={() => setViewPhoto(name)}><img src={uploadUrl(name)} alt="Ảnh đã gửi" /></button>)}
                {isReply && <MessageActions text={text} />}
                {message.author === "huy" && message.deliveredAt === null && <small>Chờ gửi</small>}
              </div>;
            })}
            {!reply && <small>{placeholder}</small>}
            <PlanQuestions asks={asks} onSend={async answers => {
              await answerPlanApi(head.id, answers, !direct);
              if (direct) await postBox(head.id, "send", { text: `Huy đã trả lời ${Object.keys(answers).length} câu. Đọc lại kế hoạch của phiên rồi làm tiếp.`, terminal: true });
              reload(); await refresh();
            }} />
          </div>
        </div>
        <div ref={composer}><MailComposer session={head.brain ?? undefined} command={async cmd => {
          if (!head.brain) return;
          setNavError("");
          if (head.brain.uid.startsWith("chat:")) { await openHead(false); return; }
          try { await sendTerminalReply(head.brain.uid, { text: cmd }); setTerminal(true); }
          catch (e) { setNavError(e instanceof Error ? e.message : "Không gửi được lệnh."); }
        }} recipient={recipient} showPicker label="Nhắn phiên này" suggestions={replyRequest?.owner === head.id ? [`Kiểm lại bằng chứng cho “${replyRequest.title}” giúp tôi.`] : []} enabled={live} initialText={initial?.draft} maxLength={4000}
          note={!direct && box?.presence === "offline" ? "Phiên đang đóng. Tin được giữ lại và tự gửi khi phiên mở lại." : undefined}
          deliver={async (text, images) => {
            const saved = await postBox(head.id, "send", { text, images, terminal: direct });
            nearEnd.current = true;
            if (saved.head && saved.message) recordSent(saved.head, saved.message);
            if (log.current) log.current.scrollTop = log.current.scrollHeight;
            reload();
          }} /></div>
    </MailboxTabs>}
    {viewPhoto && <ImageViewer src={uploadUrl(viewPhoto)} name="Ảnh đã gửi" startDrawing={false} onClose={() => setViewPhoto(null)} />}
  </section></QuoteScope>;
}
