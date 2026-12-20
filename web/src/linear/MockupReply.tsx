import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mascot } from "../components/ui";
import { choices, replyDelay, reviewApi, sendAfterDelay, variants, type Recipient, type ReviewFile, type ReviewTask } from "../lib/mockups";
import { Glyph } from "./Glyph";

export type Draft = { note: string; choice: typeof choices[number] | null };
type Props = {
  task: ReviewTask;
  file: ReviewFile;
  writable: boolean;
  locked: boolean;
  draft: Draft;
  update: (draft: Draft) => void;
  lock: (value: boolean) => void;
  replace: (task: ReviewTask) => void;
  toggleApproval: () => void;
  hide: () => void;
  forge: () => void;
  collapse: () => void;
};

const hints = [["← →","Đổi ảnh"],["↑ ↓","Đổi việc"],["D","Chọn bản"],["S","Ghi chú"],["Z","Hoàn tác"],["0–3","Thiết bị"]];

function RecipientIcon({ title }: {title: string}) {
  const agent = ["claude", "codex", "antigravity", "copilot"].find(a => title.toLowerCase().startsWith(a));
  if (agent === "claude" || agent === "codex" || agent === "antigravity" || agent === "copilot")
    return <Mascot agent={agent} status="running" lead size={20} />;
  return <Glyph name="UserRoundCheck" />;
}

export function MockupReply({task, file, writable, locked, draft, update, lock, replace, toggleApproval, hide, forge, collapse}: Props) {
  const [recipient, setRecipient] = useState<Recipient | null>();
  const [reload, setReload] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const composing = useRef(false);
  const mounted = useRef(false);
  const caret = useRef([0, 0, 0]);
  const endpoint = "/" + task.id + "/reply";
  const pair = variants([...task.files, ...(task.hiddenFiles ?? [])]);
  const canSend = writable && !task.done && !!recipient && !locked && (!!draft.choice || !!draft.note.trim());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel.current?.();
      cancel.current = null;
    };
  }, []);
  useEffect(() => {
    if (!writable || task.done) return;
    const controller = new AbortController();
    setRecipient(undefined);
    reviewApi<{recipient: Recipient | null}>(endpoint, {signal: controller.signal}).then(result => {
      if (!controller.signal.aborted) setRecipient(result.recipient);
    }).catch(() => { if (!controller.signal.aborted) setRecipient(null); });
    return () => controller.abort();
  }, [endpoint, reload, writable, task.done]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    function resize(box: HTMLTextAreaElement) {
      if (!matchMedia("(max-width:767px)").matches) {
        box.style.height = box.style.overflowY = "";
        return;
      }
      const follow = box.selectionStart === box.value.length;
      const scroll = box.scrollTop;
      const style = getComputedStyle(box);
      const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      const max = 6 * parseFloat(style.lineHeight) + border;
      box.style.height = "0px";
      const need = box.scrollHeight + border;
      box.style.height = Math.min(need, max) + "px";
      box.style.overflowY = need > max ? "auto" : "hidden";
      box.scrollTop = follow ? box.scrollHeight : scroll;
      box.closest(".mockup-review")?.classList.toggle("long-note", need >= max - 22);
    }
    const measure = () => resize(el);
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      el.closest(".mockup-review")?.classList.remove("long-note");
    };
  }, [draft.note]);

  function undo() {
    if (!cancel.current) return;
    cancel.current();
    cancel.current = null;
    lock(false);
    setSeconds(0);
    setFeedback("Đã hoàn tác. Bạn có thể sửa tiếp.");
    const el = input.current;
    if (el) {
      el.readOnly = false;
      el.focus({ preventScroll: true });
      el.setSelectionRange(caret.current[0], caret.current[1]);
      el.scrollTop = caret.current[2];
    }
  }

  function queue() {
    if (!canSend || !recipient || sending || cancel.current || composing.current) return;
    const box = input.current!;
    caret.current = [box.selectionStart, box.selectionEnd, box.scrollTop];
    box.blur();
    const choice = draft.choice ?? choices[2];
    const payload = { ...draft, choice, recipientId: recipient.id };
    const end = performance.now() + replyDelay;
    lock(true);
    setFeedback("");
    setSeconds(replyDelay / 1000);
    const ticker = window.setInterval(() => setSeconds(Math.max(1, Math.ceil((end - performance.now()) / 1000))), 100);
    const stop = sendAfterDelay(async () => {
      window.clearInterval(ticker);
      cancel.current = null;
      setSeconds(0);
      setSending(true);
      try {
        const result = await reviewApi<{task?:ReviewTask; recipient:Recipient; warning?:string}>(endpoint, {method:"POST",body:payload});
        if (!mounted.current) return;
        if (result.task) replace(result.task);
        update({...draft, note:""});
        setFeedback("Đã gửi - " + payload.choice + (result.warning ? " - " + result.warning : ""));
      } catch (e) {
        if (!mounted.current) return;
        setFeedback(e instanceof Error && !(e instanceof TypeError) ? e.message : "Chưa xác nhận được. Hãy kiểm tra hộp thư trước khi gửi lại.");
        setReload(n => n+1);
      } finally {
        if (mounted.current) { setSending(false); lock(false); }
      }
    });
    cancel.current = () => { window.clearInterval(ticker); stop(); };
  }

  const location = !writable ? "Chỉ xem" : task.done ? "Việc đã xong" : recipient === undefined ? "Đang tìm phiên…" : recipient?.title ?? "Chưa có phiên nhận";
  const target = <>{recipient && <RecipientIcon title={recipient.title} />}<span title={location}>{location}</span>
    {recipient === null && <button onClick={() => setReload(n => n+1)} title="Tìm lại phiên nhận" aria-label="Tìm lại phiên nhận"><Glyph name="RefreshCw"/></button>}</>;
  const canEdit = writable && !locked && !task.done;
  const changeApproval = file.approved ? "Bỏ duyệt" : "Duyệt file";
  return <aside className="mr-reply" aria-label="Trả lời">
    <div className="mr-say">
      <strong>Trả lời</strong>
      <span className="mr-to">{target}</span>
      <button className="mr-icon desktop-only" aria-label="Thu gọn phần trả lời" title="Thu gọn phần trả lời" onClick={collapse} disabled={locked}><Glyph name="PanelRightClose"/></button>
      <button className="mr-icon mobile-only" aria-label="Ẩn file" disabled={!canEdit} onClick={hide}><Glyph name="EyeOff"/></button>
      <button className="mr-icon mobile-only" aria-label="Sửa bằng Forge" disabled={!canEdit} onClick={forge}><Glyph name="Pencil"/></button>
      <button className="mr-icon mobile-only" aria-label={changeApproval} disabled={!canEdit} onClick={toggleApproval}><Glyph name={file.approved?"Undo2":"Check"}/></button>
    </div>
    <div className="mr-content">
      {pair.length>0 && <div className="mr-choices" role="radiogroup" aria-label="Chọn bản">
        {choices.map((label,i) => <button key={label} role="radio" disabled={!canEdit} aria-checked={label===draft.choice}
          onClick={() => { update({...draft,choice:label}); setFeedback(""); }}
          onKeyDown={e => {
            if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const n = (i + (["ArrowLeft","ArrowUp"].includes(e.key) ? 2 : 1)) % choices.length;
            const b = e.currentTarget.parentElement!.children[n] as HTMLButtonElement;
            b.focus(); b.click();
          }}>{label}</button>)}
      </div>}
      <label className="desktop-only" htmlFor="mr-memo">Ghi chú</label>
      <div className="mr-sendline">
        <textarea id="mr-memo" ref={input} rows={1} aria-label="Ghi chú" enterKeyHint="enter"
          placeholder={matchMedia("(max-width:767px)").matches ? "Ghi chú cho agent" : "Bạn muốn chỉnh gì thêm?"}
          value={draft.note} readOnly={!canEdit}
          onCompositionStart={() => {composing.current=true;}} onCompositionEnd={() => {composing.current=false;}}
          onChange={e=>{update({...draft,note:e.target.value});setFeedback("");}}/>
        <div className="mr-target desktop-only">Gửi tới<b>{target}</b></div>
        <button className="mr-primary" onClick={queue} disabled={!canSend || sending || (!pair.length && !draft.note.trim())} title={location}>
          <Glyph name="Send"/>{sending?"Đang gửi":"Gửi"}
        </button>
      </div>
      {(seconds>0 || feedback) && <div role="status" className="mr-status">
        {seconds>0 ? <><span>Sẽ gửi sau {seconds} giây</span><button className="mr-undo" onClick={undo}>Hoàn tác</button></> : feedback}
      </div>}
      <div className="mr-tools desktop-only">
        <button onClick={forge} disabled={!canEdit}><Glyph name="WandSparkles"/>Sửa bằng Forge</button>
        <button onClick={hide} disabled={!canEdit}><Glyph name="EyeOff"/>Ẩn file</button>
      </div>
    </div>
    <div className="mr-hints desktop-only">{hints.map(([key,meaning])=><span key={key}><kbd>{key}</kbd>{meaning}</span>)}</div>
  </aside>;
}
