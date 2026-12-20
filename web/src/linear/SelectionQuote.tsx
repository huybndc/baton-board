import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { appendQuote } from '../lib/selectionQuote';
import './selection-quote.css';

const eventName = 'baton:quote';
export function useQuoteInput(ref: RefObject<HTMLTextAreaElement | null>, edit: (text: string) => void) {
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    const receive = (e: Event) => {
      const { text, source, at } = (e as CustomEvent<{ text: string; source: string; at?: string }>).detail;
      const next = appendQuote(input.value, text, source, at);
      edit(next);
      requestAnimationFrame(() => {
        if (!input.isConnected) return;
        input.focus(); input.setSelectionRange(next.length, next.length);
        input.scrollTop = input.scrollHeight;
      });
    };
    input.addEventListener(eventName, receive);
    return () => input.removeEventListener(eventName, receive);
  });
}
interface Pick { text: string; source: string; at?: string; rect: DOMRect; input?: HTMLTextAreaElement }
export function QuoteScope({ children, onQuote }: { children: ReactNode; onQuote?: (q: {text:string; source:string; at?:string}) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const clear = () => { setPick(null); setError(''); };
    const read = () => {
      if (bar.current?.contains(document.activeElement)) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) { clear(); return; }
      const range = selection.getRangeAt(0);
      const element = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
      const start = element(range.startContainer), end = element(range.endContainer);
      const source = start?.closest<HTMLElement>('[data-quote-source]');
      // Native paragraph selection may end at offset 0 in the next block.
      // Accept that boundary only when no text beyond this message is selected.
      let endsInSource = !!source && !!end && source.contains(end);
      if (source && end && !endsInSource) {
        const tail = range.cloneRange();
        tail.setStartAfter(source);
        endsInSource = !tail.toString().trim();
      }
      const input = Array.from(root.current?.querySelectorAll<HTMLTextAreaElement>('textarea[data-quote-input]') ?? []).find(el => el.closest('[data-quote-scope]') === root.current);
      if (!source || !end || !root.current?.contains(source) || source.closest('[data-quote-scope]') !== root.current || !endsInSource || start?.closest('input,textarea,[contenteditable="true"]') || end.closest('input,textarea,[contenteditable="true"]') || (!onQuote && !input) || input?.disabled || input?.readOnly) { clear(); return; }
      setPick({ text: selection.toString(), source: source.dataset.quoteSource!, at: source.dataset.quoteAt, rect: range.getBoundingClientRect(), input });
      setError('');
    };
    const outside = (e: PointerEvent) => { if (!bar.current?.contains(e.target as Node)) clear(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') clear(); else if (e.key === 'Shift' || e.key.startsWith('Arrow')) read(); };
    document.addEventListener('selectionchange', read);
    document.addEventListener('pointerup', read);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keyup', key);
    window.addEventListener('resize', clear);
    document.addEventListener('scroll', clear, true);
    return () => {
      document.removeEventListener('selectionchange', read); document.removeEventListener('pointerup', read);
      document.removeEventListener('pointerdown', outside); document.removeEventListener('keyup', key);
      window.removeEventListener('resize', clear); document.removeEventListener('scroll', clear, true);
    };
  }, [onQuote]);
  useLayoutEffect(() => {
    if (!pick || !bar.current) return;
    const b = bar.current.getBoundingClientRect(), r = pick.rect;
    bar.current.style.left = `${Math.max(8, Math.min(r.left, innerWidth - b.width - 8))}px`;
    const top = r.top - b.height - 8;
    bar.current.style.top = `${Math.max(8, Math.min(top >= 8 ? top : r.bottom + 8, innerHeight - b.height - 8))}px`;
  }, [pick, error]);
  return <div ref={root} data-quote-scope style={{ display: 'contents' }}>{children}{pick && createPortal(
    <div ref={bar} className="ln-selection-quote" role="toolbar" aria-label="Vùng chọn" onPointerDown={e => e.preventDefault()}>
      <button type="button" className="ln-btn sm" onClick={async () => {
        try { await navigator.clipboard.writeText(pick.text); setPick(null); } catch { setError('Chưa sao chép được. Bạn dùng Ctrl+C nhé.'); }
      }}>Sao chép</button>
      <button type="button" className="ln-btn sm" onClick={() => {
        if (onQuote) onQuote(pick);
        else if (pick.input?.isConnected && !pick.input.disabled && !pick.input.readOnly) pick.input.dispatchEvent(new CustomEvent(eventName, { detail: pick }));
        setPick(null); window.getSelection()?.removeAllRanges();
      }}>Trích dẫn</button>
      {error && <span role="alert">{error}</span>}
    </div>, root.current!)}</div>;
}
