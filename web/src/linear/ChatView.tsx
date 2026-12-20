import { DialogQuestions } from "./DialogQuestions";
import { ApiError } from "../lib/batonApi";
import { PermissionCard } from "./PermissionCard";
import type { DialogOptions, TurnSettings } from "../../../shared/dialogOptions";
import { DialogModelPicker } from "./DialogModelPicker";
import { useAutoGrowTextarea } from "../lib/useAutoGrowTextarea";
import { mailDraft } from "../lib/mailDraft";
import { ChangesPane } from "./ChangesPane";
import { PermissionLabel, MessageActions, MessageTime, ViewMode } from "./Conversation";
import { Glyph } from "./Glyph";
import { SessionTabs } from "./SessionTabs";
import { QuoteScope, useQuoteInput } from "./SelectionQuote";
import { handoffLabel } from "../lib/handoff";
import { useLive } from "../lib/liveStore";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useLayoutEffect } from "react";
import { afterExpand, atBottom } from "../lib/stickToBottom";
import { Dot, Mascot } from "../components/ui";
import { BACKGROUND_META, statusMeta } from "../lib/sessionGroups";
import { useNavigate, useParams } from "react-router-dom";
import { answerChat, closeChat, dialogOptions, interruptChat, NO_ASK_AGENTS, sendChat, useChat } from "../lib/chatApi";
import { chatTerminal } from "../lib/openChatTerminal";
import { composerKeys } from "./composerKeys";
import { messageText } from "../lib/composerList";
import { toolLabel, type ChatItem } from "../lib/chatModel";
import { agents, normalizeAgentId, type AgentId } from "../fixtures/data";
import { splitImageNote, uploadUrl } from "../lib/chatImages";
import { AttachButton, ImageStrip, ImageViewerHost, useImages } from "./useImages";
import { MessageBody } from "./MessageBody";
import "./chat.css";

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const STATE_TEXT = { idle: "Sẵn sàng", working: "Đang làm", waiting: "Chờ quyền", closed: "Đã tắt", interrupted: "Gián đoạn" } as const;

const fileOf = (input: unknown): string => {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return String(i.file_path ?? i.notebook_path ?? "");
};

function Diff({ input }: { input: unknown }) {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const oldS = typeof i.old_string === "string" ? i.old_string : "";
  const newS = (typeof i.new_string === "string" ? i.new_string : typeof i.content === "string" ? i.content : "").replace(/\n$/, "");
  if (!oldS && !newS) return null;
  return (
    <pre className="ch-out ln-mono">
      {oldS.split("\n").map((l, n) => (oldS ? <span className="d" key={`o${n}`}>- {l}</span> : null))}
      {newS.split("\n").slice(0, 60).map((l, n) => (
        <span className="p" key={`n${n}`}>+ {l}</span>
      ))}
    </pre>
  );
}

function ToolCard({ item, live }: { item: Extract<ChatItem, { k: "tool" }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const status = item.result ? (item.result.isError ? "lỗi" : "xong") : live ? "đang chạy" : "bị ngắt";
  return (
    <div className="ch-tool">
      <button type="button" className="ch-th" aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{item.name}</b>
        <span className="l ln-mono">{toolLabel(item.name, item.input)}</span>
        <span className={`ch-hint ${!item.result && !live ? "warn" : ""}`}>{status}</span>
      </button>
      {FILE_TOOLS.has(item.name) && <Diff input={item.input} />}
      {open && item.result && <pre className="ch-out ln-mono">{item.result.output || "(không có kết quả)"}</pre>}
    </div>
  );
}

function PermCard({ item, who, live, onAnswer }: { item: Extract<ChatItem, { k: "permission" }>; who: string; live: boolean; onAnswer: (allow: boolean) => void }) {
  const cmd = toolLabel(item.tool, item.input);
  if (item.decision || !live) {
    return (
      <div className="ch-chip">
        {item.decision === "allow" ? "Đã cho phép" : item.decision === "deny" ? "Đã từ chối" : "Hết hiệu lực"} <b className="ln-mono">{item.tool}</b>
        <span className="ln-mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{cmd}</span>
      </div>
    );
  }
  const input = item.input as { command?: unknown } | null;
  const command = typeof input?.command === "string" ? input.command : cmd === item.tool && input ? JSON.stringify(input) : cmd;
  return <PermissionCard who={who} tool={item.tool} command={command} onAnswer={onAnswer} />;
}

function UserMsg({ text, onOpen }: { text: string; onOpen: (name: string) => void }) {
  const { text: body, images } = splitImageNote(text);
  return (
    <div className="ch-user">
      {images.length > 0 && (
        <div className="ch-sent">
          {images.map((n) => (
            <button key={n} type="button" title="Bấm để phóng to" onClick={() => onOpen(n)}><img src={uploadUrl(n)} alt="Ảnh đã gửi" /></button>
          ))}
        </div>
      )}
      {body}
    </div>
  );
}

export function ChatView() {
  const { id = "" } = useParams();
  return <Dialog key={id} id={id} />;
}

function Dialog({ id }: { id: string }) {
  const navigate = useNavigate();
  const { view, meta, error } = useChat(id);
  const { sessions, refresh: refreshBoard } = useLive();
  const current = sessions.find(s => s.uid === `chat:${id}`);
  const warning = current && (current.status === "quota" || (view.state === "working" && current.stalled))
    ? statusMeta(current).text : null;
  const transferred = handoffLabel(current ?? {uid:`chat:${id}`,handedOffTo:meta?.handedOffTo},sessions);
  const recipient = `head:${id}`;
  const draft = mailDraft(recipient);
  const { text, sending, error: sendError } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const setText = (value: string) => draft.edit(value);
  const quoteInput = useRef<HTMLTextAreaElement>(null);
  useQuoteInput(quoteInput, setText);
  useAutoGrowTextarea(quoteInput, text, id);
  const composing = useRef(false);
  const [options, setOptions] = useState<DialogOptions | null>(null);
  const [choice, setChoice] = useState<TurnSettings>();
  const refresh = meta?.agent === "copilot" ? view.settings : undefined;
  useEffect(() => {
    if (!meta || meta.agent === "antigravity") return;
    let current = true;
    dialogOptions(id).then(({ options }) => { if (current) setOptions(options); })
      .catch(() => { if (current) setOptions(null); });
    return () => { current = false; };
  }, [id, meta, refresh]);
  const currentModel = view.model || meta?.model || options?.current.model || "";
  const pickerValue = choice ?? { model: currentModel,
    effort: view.settings?.effort ?? meta?.effort ?? (options?.current.model === currentModel ? options.current.effort : undefined) };
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const measure = () => { if (scroll.current) stick.current = atBottom(scroll.current); };
  const img = useImages(recipient, undefined, !sending);
  const { shots, uploading, dragging, setErr, setViewer } = img;
  const who = agents[normalizeAgentId(meta?.agent ?? "claude") as AgentId]?.name ?? "Agent";
  const busy = view.state === "working" || view.state === "waiting";
  const closed = view.state === "closed";
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesCount, setChangesCount] = useState(0);
  const cut = view.state === "interrupted";
  const noAsk = NO_ASK_AGENTS.includes(meta?.agent ?? "");
  const [terminalError, setTerminalError] = useState("");
  const lastTurn = useMemo(() => view.items.reduce((last, it, n) =>
    it.k === "turn" || it.k === "user" ? n : last, -1), [view.items]);
  const asking = view.state === "waiting" && view.items.some((it, n) =>
    n > lastTurn && it.k === "permission" && !it.decision && it.tool === "AskUserQuestion");
  const terminalBusy = busy || !!view.queuedCount || !!view.background;
  useEffect(() => {
    if (!terminalBusy) setTerminalError("");
  }, [terminalBusy]);

  async function toTerminal() {
    if (!meta) return;
    setTerminalError("");
    try {
      navigate(await chatTerminal(id, refreshBoard, current?.terminalId));
    } catch (e) {
      setTerminalError(e instanceof ApiError && e.status === 409 && e.message.startsWith("Hộp thoại đang chạy")
        ? `Chờ ${who} xử lý xong các tin rồi mở lại Terminal.`
        : e instanceof Error ? e.message : "Không mở được Terminal.");
    }
  }

  useLayoutEffect(() => { stick.current = true; }, [id]);
  useLayoutEffect(() => {
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [view.items.length, view.live, view.queuedCount, terminalError]);

  const files = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of view.items) if (i.k === "tool" && FILE_TOOLS.has(i.name)) m.set(fileOf(i.input), i.name);
    return [...m];
  }, [view.items]);

  const run = (f: () => Promise<unknown>) => f().then(() => setErr(null), (e: unknown) => setErr(e instanceof Error ? e.message : "Lỗi"));
  const submit = () => {
    if (composing.current || uploading > 0 || sending) return;
    stick.current = true;
    void draft.send(async value => {
      await sendChat(id, value, shots.map(x => x.name), choice);
      setChoice(pending => pending === choice ? undefined : pending);
      img.clear();
    }, shots.length > 0);
  };

  if (error) return <div className="ln-screen"><p className="ch-err">{error}</p></div>;
  const title = meta?.title ?? meta?.cwd.split("/").slice(-2).join("/") ?? "Hộp thoại";

  return (
    <QuoteScope><div className={`ch${changesOpen ? " ch-changes-open" : ""}`}>
      <div
        className="ch-main"
        {...img.dropZone}
      >
        {dragging && <div className="ch-drop"><div>Thả ảnh vào đây để gửi cho {who}<small>PNG, JPEG, WebP, GIF - tối đa 10MB một ảnh</small></div></div>}
        <div className="ch-hdr">
          <button className="ln-btn sm ghost ln-hide-mob" onClick={() => navigate("/")}>← Tổng quan</button>
          {current && <Mascot agent={current.agent} status={current.status} lead={current.role === "head"} size={28} />}
          <b>{title}</b>
          {view.model && <span className="ch-pill ok">{view.model}</span>}
          {transferred ? <span className="ch-pill">Đã bàn giao</span> : warning ? <span className="ch-pill warn">{warning}</span> : view.state === "idle" && view.background ? (
            <span className="ln-badge info"><Dot status="running" background={view.background} />{BACKGROUND_META.text}</span>
          ) : (
            <span className={`ch-pill ${view.state === "waiting" || cut ? "warn" : ""}`}>{asking ? "Chờ trả lời" : STATE_TEXT[view.state]}</span>
          )}
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className={`ln-btn sm${changesOpen ? " primary" : " ghost"}`}
            aria-pressed={changesOpen}
            onClick={() => setChangesOpen((v) => !v)}
            title="Xem tóm tắt Groq và chi tiết thay đổi git của phiên"
          >
            Thay đổi{changesCount > 0 && <span className="cp-count-pill">{changesCount}</span>}
          </button>

          <button type="button" className="ln-btn sm ghost" onClick={() => void closeChat(id).then(() => navigate("/"))}><Glyph name="X" />Đóng phiên</button>
        </div>
        <div className="orca-tabs">
          <SessionTabs uid={`chat:${id}`} />
          <ViewMode terminal={false} disabled={!meta} change={v => { if (v) void toTerminal(); }} />
        </div>
        {terminalError && <div className="ch-terminal-note" role="alert">
          {terminalError}<button type="button" aria-label="Đóng thông báo" onClick={() => setTerminalError("")}>×</button>
        </div>}
        {transferred && <div className="ln-handoff-banner" role="status">{transferred}</div>}
        <div className="ch-scroll" ref={scroll} onScroll={measure} onClick={(e) => afterExpand(e, measure)}>
          <div className="ch-col">
            {view.items.map((it, n) => <div key={n} data-quote-source={title} data-quote-at={it.at} style={{ display: "contents" }}>{(() => {
              switch (it.k) {
                case "user":
                  return (
                    <div key={n} data-quote-source={title} data-quote-at={it.at}>
                      <UserMsg text={it.text} onOpen={(name) => setViewer({ src: uploadUrl(name), name, draw: false, from: null })} />
                      <MessageTime at={it.at} />
                    </div>
                  );
                case "text":
                  return (
                    <div key={n} data-quote-source={title} data-quote-at={it.at} className="ch-asst">

                      <div className="ch-body orca-answer"><MessageBody text={it.text} bold /><MessageActions text={it.text} at={it.at} /></div>
                    </div>
                  );
                case "thinking":
                  return <div key={n} className="ch-chip">Đã suy nghĩ</div>;
                case "tool":
                  if (asking && n > lastTurn && it.name === "AskUserQuestion" && !it.result) return null;
                  return <ToolCard key={n} item={it} live={busy} />;
                case "permission": {
                  const live = view.state === "waiting" && n > lastTurn;
                  if (it.tool === "AskUserQuestion" && live && !it.decision) {
                    return <DialogQuestions key={it.reqId} input={it.input}
                      onAnswer={(allow, answers) => answerChat(id, it.reqId, allow, answers)} />;
                  }
                  return <PermCard key={n} item={it} who={who} live={live} onAnswer={(a) => void run(() => answerChat(id, it.reqId, a))} />;
                }
                case "turn":
                  return <div key={n} className="ch-hint">{it.ok ? "Xong lượt" : "Lượt lỗi"}{it.costUsd !== null ? ` - $${it.costUsd.toFixed(3)}` : ""}</div>;
                case "error":
                  return (
                    <div key={n} className="ch-err">
                      {it.message}

                    </div>
                  );
              }
            })()}</div>)}
            {view.live && (
              <div data-quote-source={title} className="ch-asst">

                <div className="ch-body orca-answer"><MessageBody text={view.live} bold /><MessageTime at={view.liveAt} /></div>
              </div>
            )}
            {view.state === "working" && !warning && !view.live && <div className="ch-live"><i /> Đang làm…</div>}
            {cut && (
              <div className="ch-cut" role="status">
                <b>Lượt này bị ngắt giữa chừng</b>
                Tiến trình của agent đã dừng trước khi lượt xong, nên chưa có kết quả. Lệnh đang chạy dở không tự chạy lại. Nhắn tiếp nếu muốn {who} làm tiếp.
              </div>
            )}
          </div>
        </div>
        <div className="ch-comp">
          <div className="ch-box orca-entry">
            {sendError && <p role="alert">{sendError}</p>}
            <ImageStrip img={img} />
            {!!view.queuedCount && <div className="ch-queue" role="status">
              <b>{view.queuedCount} tin đang chờ</b>
              <ol>{view.queued?.map((preview,i) => <li key={i}>{preview || "Ảnh đính kèm"}</li>)}</ol>
            </div>}
            <textarea ref={quoteInput} data-quote-input
              rows={1} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
              value={text}
              placeholder={closed ? "Tiến trình đã tắt, nhắn tiếp sẽ nối lại hội thoại" : busy ? "Nhắn tiếp để thêm vào hàng chờ…" : cut ? `Nhắn tiếp cho ${who}…` : `Nhắn cho ${who}…`}
              readOnly={sending} {...composerKeys(setText, submit)}
            />
            <div className="ch-bar orca-controls">
              <AttachButton img={img} />
              {meta && !noAsk && <PermissionLabel mode={meta.mode} />}
              {/^• /m.test(text) && <small>Enter thêm mục / Enter 2 lần hoặc Ctrl+Enter gửi</small>}
              {noAsk && <span className="ch-pill warn" title="agy chạy không hỏi: lệnh cần quyền sẽ bị từ chối và báo lỗi">{who} không hỏi quyền</span>}
              <span style={{ flex: 1 }} />
              {options && <DialogModelPicker options={options} value={pickerValue} onChange={setChoice} />}
              {busy && (
                <button type="button" className="ch-stop" aria-label="Dừng" onClick={() => void run(() => interruptChat(id))} />
              )}
              <button type="button" className="orca-send" aria-label="Gửi" disabled={(!messageText(text) && shots.length === 0) || uploading > 0 || sending} onClick={submit}><Glyph name="ArrowUp" /></button>
            </div>
          </div>
        </div>
      </div>
      <ImageViewerHost img={img} />
      <ChangesPane
        sessionId={`chat:${id}`}
        open={changesOpen}
        onClose={() => setChangesOpen(false)}
        onCountChange={setChangesCount}
        refreshKey={`${view.state}:${view.items.length}`}
      />
      {!changesOpen && files.length > 0 && (
      <aside className="ch-files">
        <h3>Tệp thay đổi - {files.length}</h3>
        {files.map(([f, how]) => (
          <div key={f} className="ch-frow ln-mono" title={f}>{f.split("/").slice(-2).join("/")}<em>{how === "Write" ? "mới" : "sửa"}</em></div>
        ))}
      </aside>
      )}
    </div></QuoteScope>
  );
}
