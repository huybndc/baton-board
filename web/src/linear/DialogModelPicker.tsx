import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { DialogOptions, TurnSettings } from "../../../shared/dialogOptions";

type Props = { options: DialogOptions; value: TurnSettings; onChange: (value: TurnSettings) => void };

export function DialogModelPicker({ options, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const popup = useRef<HTMLDivElement>(null);
  const selected = options.models.find(m => m.id === value.model);
  const efforts = selected?.efforts ?? [];
  const effort = efforts.includes(value.effort ?? "") ? value.effort : selected?.defaultEffort;
  const chooseModel = (id: string) => {
    const model = options.models.find(m => m.id === id)!;
    onChange({ model: id, effort: effort && model.efforts.includes(effort) ? effort : model.defaultEffort });
  };

  useLayoutEffect(() => {
    const button = trigger.current;
    const box = button?.closest(".ch-box");
    const menu = popup.current;
    if (!open || !button || !box || !menu) return;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const top = box.getBoundingClientRect().top;
      menu.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - menu.offsetWidth - 8)) + "px";
      menu.style.bottom = window.innerHeight - top + 4 + "px";
      menu.style.maxHeight = Math.max(0, top - 12) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const first = root.current?.querySelector<HTMLInputElement>("fieldset input:checked") ?? root.current?.querySelector<HTMLInputElement>("fieldset input");
    first?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  if (options.models.length < 2 && efforts.length < 2) return null;
  return <div className="ch-picker" ref={root}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => {
      if (open && e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.current?.focus(); }
    }}>
    <button type="button" className="ch-picker-trigger" ref={trigger} aria-expanded={open} aria-controls={panel}
      aria-haspopup="dialog" onClick={() => setOpen(v => !v)}>
      <strong>{selected?.label || value.model || "Chọn model"}</strong>
      {effort && <span>{effort}</span>}
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
    </button>
    {open && <div id={panel} ref={popup} className="ch-picker-panel" role="dialog" aria-labelledby={panel + "-title"}>
      <h2 id={panel + "-title"}>Lượt tiếp theo</h2>
      {options.models.length > 1 && <fieldset className="ch-picker-models"><legend>Model</legend>
        {options.models.map(m => <label key={m.id}><input type="radio" name={panel + "-model"}
          checked={m.id === value.model} onChange={() => chooseModel(m.id)} />{m.label}<span aria-hidden="true">✓</span></label>)}
      </fieldset>}
      {efforts.length > 1 && <fieldset><legend>Effort</legend><div className="ch-picker-efforts">
        {efforts.map(e => <label key={e}><input type="radio" name={panel + "-effort"} checked={e === effort}
          onChange={() => onChange({ model: value.model, effort: e })} />{e}</label>)}
      </div></fieldset>}
    </div>}
  </div>;
}
