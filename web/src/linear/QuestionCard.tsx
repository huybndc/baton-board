import { PermissionCard } from "./PermissionCard";
// A pending question in the agent's own words, and the turn's status line. Shared by "Hộp thư" and
// "Hội thoại". Picking only marks an entry; nothing reaches the session before "Gửi lựa chọn".
import { Glyph } from "./Glyph";
import { useId, useState } from "react";
import { sendSessionChoice } from "../lib/batonApi";
import { activityView, permissionChoices, shownOptions, type Activity, type ChoiceBox } from "../lib/choice";
import "./question.css";

export function ActivityBar({ activity, waitingHint, detail }: { activity: Activity; waitingHint?: string; detail?: string }) {
  const v = activityView(activity, waitingHint);
  const text = v.detail ?? detail ?? null;
  return (
    <div className={`qc-act ${v.tone}`} role="status" data-testid="activity-bar">
      {v.tone === "run" ? <span className="qc-spin" aria-hidden="true" /> : <span aria-hidden="true">{v.tone === "ok" ? "✓" : v.tone === "ask" ? "⏸" : "!"}</span>}
      <b>{v.title}</b>
      {text && <code title={text}>{text}</code>}
      {v.right && <span className="qc-right">{v.right}</span>}
    </div>
  );
}

export function QuestionCard({ sessionId, box, tag, who, onSent }: { who: string; sessionId: string; box: ChoiceBox; tag: string; onSent?: (answer: string) => void }) {
  const name = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const options = shownOptions(box);
  const choice = options.find((o) => o.index === picked) ?? null;
  const ready = choice !== null && !busy && !sent && (!choice.other || text.trim().length > 0);

  const send = async (answer: typeof choice) => {
    if (busy || sent || !answer) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await sendSessionChoice(sessionId, box, answer.index, text.trim());
      if (result === "sent") {
        setSent(true);
        onSent?.(answer.other ? text.trim() : answer.label);
      } else setNote("Màn hình phiên vừa đổi nên chưa gửi câu trả lời. Xem lại rồi bấm lần nữa.");
    } catch (e) {
      setNote(e instanceof Error && e.message ? e.message : "Không gửi được tới phiên");
    } finally {
      setBusy(false);
    }
  };

  const permission = permissionChoices(box);
  if (permission) return <>
    <PermissionCard who={who} tool={box.header || "lệnh"} command={box.question} busy={busy || sent}
      onAnswer={allow => void send(options[allow ? permission.allow : permission.deny])} />
    {note && <div role="alert" className="qc-note">{note}</div>}
  </>;

  return (
    <div className="qc" data-testid="question-card">
      {tag && <div className="qc-tag">{tag}</div>}
      <h2 className="qc-question">{box.question}</h2>
      {box.said && <p className="qc-said">{box.said}</p>}
      <div className="qc-opts" role="radiogroup" aria-label="Các lựa chọn">
        {options.map(o => <div className={`qc-opt${picked === o.index ? " on" : ""}`} key={o.index}>
          <label>
            <input type="radio" name={name} checked={picked === o.index} disabled={busy || sent} onChange={() => setPicked(o.index)} />
            <b>{o.other ? "Tự trả lời" : box.options[o.index].label}</b>
            {box.options[o.index].recommended && <em>Gợi ý</em>}
            {!o.other && o.description && <small>{o.description}</small>}
          </label>
          {o.other && <textarea rows={1} value={text} placeholder="Nhập câu trả lời khác…" aria-label="Câu trả lời của bạn"
            disabled={busy || sent} onFocus={() => setPicked(o.index)} onChange={e => { setPicked(o.index); setText(e.target.value); }} />}
        </div>)}
      </div>
      {note && <div role="alert" className="qc-note">{note}</div>}
      <div className="qc-foot">
        <span>{sent ? "Đã gửi. Đang chờ phiên nhận…" : options.some(o => o.other) ? "Chọn một phương án hoặc tự nhập câu trả lời." : "Chọn một phương án rồi bấm Gửi lựa chọn."}</span>
        <button type="button" className="ln-btn primary" disabled={!ready} onClick={() => ready && void send(choice)}>
          <Glyph name="ArrowUp" />{busy ? "Đang gửi…" : "Gửi lựa chọn"}
        </button>
      </div>
    </div>
  );
}
