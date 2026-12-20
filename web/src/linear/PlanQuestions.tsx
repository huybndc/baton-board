import { useState } from "react";
import type { Decision } from "../lib/sessionGroups";

export type Answer = { kind: "suggest" | "no" | "other"; text: string };

/** What the head reads in the plan file for each kind of answer. */
export const answerText = (a: Answer): string => (a.kind === "suggest" ? "theo gợi ý" : a.kind === "no" ? "không" : a.text.trim());

function AllQuestions({ asks, chosen, setChosen }: { asks: Decision[]; chosen: Record<string, Answer>; setChosen: (id: string, a: Answer | null) => void }) {
  return (
    <div className="ln-mail-questions">
      {asks.map((d, i) => {
        const a = chosen[d.id];
        return (
          <div key={d.id} className="ln-mail-q">
            <div className="min-w-0">
              <div>{d.question}</div>
              {d.suggest && <div className="ln-mm-sub">Gợi ý: {d.suggest}</div>}
              {a?.kind === "other" && (
                <input
                  className="ln-input mt-2 w-full"
                  autoFocus
                  value={a.text}
                  placeholder="Ý của bạn cho nhạc trưởng"
                  onChange={(e) => setChosen(d.id, { kind: "other", text: e.target.value })}
                />
              )}
            </div>
            <div className="ln-mm-pick" role="radiogroup" aria-label={`Câu ${i + 1}`}>
              {(
                [
                  ["suggest", "Theo gợi ý"],
                  ["no", "Không"],
                  ["other", "Ý khác"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={a?.kind === k}
                  className={a?.kind === k ? "on" : ""}
                  onClick={() => setChosen(d.id, a?.kind === k ? null : { kind: k, text: k === "other" ? (a?.text ?? "") : "" })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function PlanQuestions({ asks, onSend }: { asks: Decision[]; onSend: (answers: Record<string, string>) => Promise<void> }) {
  const [chosen, setChosen] = useState<Record<string, Answer>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = asks.flatMap(d => chosen[d.id] && answerText(chosen[d.id]) ? [[d.id, answerText(chosen[d.id])]] : []);
  const send = async () => {
    setBusy(true);
    setError("");
    try { await onSend(Object.fromEntries(ready)); setChosen({}); }
    catch (e) { setError(e instanceof Error ? e.message : "Không gửi được câu trả lời."); }
    finally { setBusy(false); }
  };
  if (!asks.length) return null;
  return <section className="ln-mail-ask">
    <strong>Chờ bạn: {asks.length} câu</strong>
    <AllQuestions asks={asks} chosen={chosen} setChosen={(id, answer) => setChosen(prev => {
      const next = { ...prev };
      if (answer) next[id] = answer; else delete next[id];
      return next;
    })} />
    {error && <p role="alert">{error}</p>}
    <footer>
      <button className="ln-link" onClick={() => setChosen(Object.fromEntries(asks.map(d => [d.id, { kind: "suggest", text: "" }])))}>Theo gợi ý cho tất cả</button>
      <button className="ln-btn primary sm" disabled={busy || !ready.length} onClick={() => void send()}>Gửi {ready.length || ""} câu cho nhạc trưởng</button>
    </footer>
  </section>;
}
