import { useId, useState } from "react";
import "./question.css";

type Option = { label: string; description?: string; other?: boolean };
type Question = { question: string; multiSelect: boolean; options: Option[] };
type Selection = { picked: number[]; text: string };

function questionsOf(input: unknown): Question[] {
  const raw = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw)) return [];
  const result: Question[] = [];
  for (const q of raw) {
    if (typeof q?.question !== "string" || !q.question.trim() || result.some(item => item.question === q.question)) return [];
    const options: Option[] = [];
    for (const option of Array.isArray(q.options) ? q.options : []) {
      if (typeof option?.label !== "string" || !option.label.trim()) return [];
      options.push({
        label: option.label,
        description: typeof option.description === "string" ? option.description : undefined,
        other: option.other === true || option.isOther === true || /^(khác|other)$/i.test(option.label.trim()),
      });
    }
    if ((!options.length || q.allowOther || q.allowCustom) && !options.some(o => o.other)) {
      options.push({ label: "Khác", other: true });
    }
    result.push({ question: q.question, options, multiSelect: q.multiSelect === true });
  }
  return result;
}

export function DialogQuestions({ input, onAnswer }: {
  input: unknown;
  onAnswer: (allow: boolean, answers?: Record<string, string>) => Promise<unknown>;
}) {
  const id = useId();
  const questions = questionsOf(input);
  const [choices, setChoices] = useState<Record<number, Selection>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answers = questions.map(({question, options}, i) => {
    const values = options.flatMap((o,j) => choices[i]?.picked.includes(j) ? [o.other ? choices[i].text.trim() : o.label] : []);
    return [question, values.length && values.every(Boolean) ? values.join(", ") : ""];
  });
  const complete = answers.length > 0 && answers.every(([,value]) => value);
  async function send(allow: boolean) {
    if (busy || (allow && !complete)) return;
    setBusy(true);
    setError("");
    try {
      await onAnswer(allow, allow ? Object.fromEntries(answers) : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không gửi được câu trả lời.");
      setBusy(false);
    }
  }
  return <div className="ln-card orca-question"><div className="qc">
    {!questions.length && <p role="alert">Không đọc được câu hỏi.</p>}
    {questions.map(({question, options, multiSelect}, i) => {
      const choice = choices[i] ?? {picked: [], text: ""};
      function update(picked: number[], text = choice.text) {
        setChoices(prev => ({ ...prev, [i]: { picked, text } }));
      }
      return <div key={i}>
        <h2 className="qc-question">{question}</h2>
        <div className="qc-opts" role={multiSelect ? "group" : "radiogroup"} aria-label={question}>
          {options.map((o,j) => {
            const selected = choice.picked.includes(j);
            return <div key={j} className={`qc-opt${selected ? " on" : ""}`}>
              <label>
                <input type={multiSelect ? "checkbox" : "radio"} name={`${id}-${i}`} checked={selected} disabled={busy}
                  onChange={e => update(!multiSelect ? [j] : e.target.checked ? [...choice.picked,j] : choice.picked.filter(k => k !== j))} />
                <b>{o.label}</b>{o.description && <small>{o.description}</small>}
              </label>
              {o.other && selected && <textarea rows={1} disabled={busy} aria-label="Câu trả lời khác"
                value={choice.text} placeholder="Nhập câu trả lời khác…" onChange={e => update(choice.picked, e.target.value)} />}
            </div>;
          })}
        </div>
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
    <div className="qc-foot">
      <button type="button" className="ln-btn" disabled={busy} onClick={() => void send(false)}>Từ chối</button>
      <button type="button" className="ln-btn primary" disabled={busy || !complete} onClick={() => void send(true)}>Gửi lựa chọn</button>
    </div>
  </div></div>;
}
