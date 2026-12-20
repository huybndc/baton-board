import { useState } from "react";
import type { Session } from "../fixtures/data";
import { messageTime } from "../lib/chatModel";
import { Glyph } from "./Glyph";

export function ViewMode({ terminal, change, disabled }: {
  terminal: boolean; change: (terminal: boolean) => void; disabled?: boolean;
}) {
  return <div className="ln-seg orca-mode" role="tablist" aria-label="Chế độ xem phiên" onKeyDown={e => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === "End" || (e.key !== "Home" && !terminal);
    if (next && disabled) return;
    e.currentTarget.querySelectorAll("button")[Number(next)].focus();
    change(next);
  }}>
    {[false, true].map(value => <button type="button" role="tab" key={String(value)}
      tabIndex={value === terminal ? 0 : -1} disabled={value && disabled} aria-selected={value === terminal} onClick={() => change(value)}>
      {value ? "Terminal" : "Hội thoại"}
    </button>)}
  </div>;
}

export function WorkSteps({ steps, running, elapsed }: { steps: string[]; running?: boolean; elapsed?: number | null }) {
  const duration = elapsed == null ? "" : [elapsed >= 60 && Math.floor(elapsed / 60) + " phút", elapsed % 60 + " giây"].filter(Boolean).join(" ");
  return <details name="agent-steps" className="orca-steps">
    <summary><Glyph name="Clock3" />{running ? "Đang làm việc" : "Đã làm việc"} {duration || steps.length + " bước"}<Glyph name="ChevronDown" /></summary>
    {steps.map((step, i) => <pre key={i}>{step}</pre>)}
  </details>;
}

export function MessageTime({ at }: { at?: number }) {
  const time = messageTime(at);
  return time && <time className="ch-time" dateTime={time.iso} title={time.title}>{time.label}</time>;
}

export function MessageActions({ text, at }: { text: string; at?: number }) {
  const [result, setResult] = useState("");
  return <div className="orca-utils">
    <button type="button" title="Sao chép" aria-label="Sao chép" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setResult("Đã chép"); }
      catch { setResult("Chọn chữ rồi nhấn Ctrl+C để sao chép."); }
      window.setTimeout(() => setResult(""), 2000);
    }}><Glyph name="Copy" /></button>
    <button type="button" title="Trích dẫn" aria-label="Trích dẫn" onClick={e => {
      const source = e.currentTarget.closest<HTMLElement>("[data-quote-source]");
      const scope = source?.closest("[data-quote-scope]");
      const input = Array.from(scope?.querySelectorAll<HTMLTextAreaElement>("textarea[data-quote-input]") ?? [])
        .find(el => el.closest("[data-quote-scope]") === scope && el.getClientRects().length);
      if (!input || input.readOnly) return;
      input.dispatchEvent(new CustomEvent("baton:quote", { detail: { text, source: source?.dataset.quoteSource, at: source?.dataset.quoteAt } }));
    }}><Glyph name="Quote" /></button>
    <MessageTime at={at} />
    <span role="status">{result}</span>
  </div>;
}

export function PermissionLabel({ mode }: { mode?: string }) {
  if (!mode || ["auto", "auto_review", "bypassPermissions", "allow-all"].includes(mode)) return null;
  return <span title="Quyền khi mở hộp thoại"><Glyph name="ShieldCheck" />{mode === "default" ? "Hỏi trước" : mode}</span>;
}

// A terminal owns its model and permissions. Let its own picker confirm the change.
export function SessionOptions({ session, command, disabled }: {
  session: Session; command: (cmd: string) => void; disabled: boolean;
}) {
  const canSetPermissions = session.agent === "claude" || session.agent === "codex";
  if (session.agent === "shell") return <span className="ml-auto" />;
  return <>
    {canSetPermissions && <button type="button" disabled={disabled} title="Quyền thực thi trong Terminal" onClick={() => command("/permissions")}>
      <Glyph name="ShieldCheck" />Quyền<Glyph name="ChevronDown" />
    </button>}
    <button className="orca-model" type="button" disabled={disabled} title="Chọn model trong Terminal" onClick={() => command("/model")}>
      {session.model ? <code>{session.model}</code> : <span>Model</span>}<Glyph name="ChevronDown" />
    </button>
  </>;
}
