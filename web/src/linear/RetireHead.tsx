// Nút "Cho nghỉ" + khung hỏi lại neo cạnh nút (Huỷ / Cho nghỉ, focus nút xác nhận, Esc đóng).
import { useEffect, useRef, useState } from "react";
import type { Session } from "../fixtures/data";
import { retireAsk } from "../lib/retireAsk";

export type RetireHandler = (planId: string, brain: Session | null) => Promise<void>;

export function RetireHead({ id, brain, sessionCount, onRetire, link = false }: { id: string; brain: Session | null; sessionCount: number; onRetire?: RetireHandler; link?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) confirmBtn.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  if (!onRetire) return null;
  const q = retireAsk(brain !== null, sessionCount);
  const close = () => {
    setOpen(false);
    setErr(null);
    trigger.current?.focus();
  };
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onRetire(id, brain);
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không cho nghỉ được");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span
      ref={root}
      className="ln-retire"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={link ? "ln-link ln-retire-link" : "ln-btn sm danger"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        Cho nghỉ
      </button>
      {open && (
        <div className="ln-retire-pop" role="dialog" aria-label={q.title}>
          <b>{q.title}</b>
          <p>{q.body}</p>
          {err && <p className="ln-retire-err">{err}</p>}
          <div className="ln-retire-act">
            <button type="button" className="ln-btn sm" onClick={close} disabled={busy}>
              Huỷ
            </button>
            <button ref={confirmBtn} type="button" className="ln-btn sm danger-solid" onClick={() => void go()} disabled={busy}>
              {busy ? "Đang cho nghỉ…" : "Cho nghỉ"}
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
