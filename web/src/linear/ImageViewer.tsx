import { useCallback, useEffect, useRef, useState } from "react";

type Stroke = { color: string; width: number; points: [number, number][] };
const COLORS: [string, string][] = [["rgb(255,59,48)", "Đỏ"], ["rgb(255,204,0)", "Vàng"], ["rgb(52,199,89)", "Xanh lá"], ["rgb(255,255,255)", "Trắng"]];
const WIDTHS: [number, string][] = [[3, "Nét mảnh"], [6, "Nét vừa"], [12, "Nét dày"]];

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** Full-frame viewer: zoom, and a pen to mark the image. "Xong" returns the marked copy as a PNG. */
export function ImageViewer({ src, name, canDraw = true, startDrawing = false, onClose, onSaveDrawn }: { src: string; name: string; canDraw?: boolean; startDrawing?: boolean; onClose: () => void; onSaveDrawn?: (blob: Blob, name: string) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const ink = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [fit, setFit] = useState(1);
  const [drawing, setDrawing] = useState(startDrawing && canDraw);
  const [color, setColor] = useState(COLORS[0][0]);
  const [width, setWidth] = useState(WIDTHS[1][0]);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const live = useRef<Stroke | null>(null);

  const measure = useCallback(() => {
    const f = frame.current;
    if (f && size) setFit(Math.min((f.clientWidth - 24) / size[0], (f.clientHeight - 24) / size[1], 1));
  }, [size]);
  useEffect(() => {
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [measure]);

  const scale = zoom === "fit" ? fit : zoom;
  const step = (k: number) => setZoom(Math.min(4, Math.max(0.1, scale * k)));

  const paint = useCallback(
    (all: Stroke[]) => {
      const c = ink.current;
      const g = c?.getContext("2d");
      if (!c || !g) return;
      g.clearRect(0, 0, c.width, c.height);
      g.lineCap = g.lineJoin = "round";
      for (const s of all) {
        g.strokeStyle = s.color;
        g.lineWidth = s.width;
        g.beginPath();
        s.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        if (s.points.length === 1) g.lineTo(s.points[0][0] + 0.1, s.points[0][1]);
        g.stroke();
      }
    },
    [],
  );
  useEffect(() => paint(strokes), [strokes, paint, size]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);

  const at = (e: React.PointerEvent): [number, number] => {
    const r = ink.current!.getBoundingClientRect();
    return [((e.clientX - r.left) * ink.current!.width) / r.width, ((e.clientY - r.top) * ink.current!.height) / r.height];
  };
  const lineW = size ? width * Math.max(1, size[0] / 1000) : width;

  const finish = () => {
    const c = document.createElement("canvas");
    const el = img.current;
    if (!el || !ink.current || !size) return;
    c.width = size[0];
    c.height = size[1];
    const g = c.getContext("2d")!;
    g.drawImage(el, 0, 0, size[0], size[1]);
    g.drawImage(ink.current, 0, 0);
    c.toBlob((b) => b && onSaveDrawn?.(b, name.replace(/\.[a-z]+$/i, "") + "-đã-vẽ.png"), "image/png");
  };

  return (
    <div className="iv" role="dialog" aria-modal="true" aria-label="Xem ảnh">
      <div className="iv-bar">
        {drawing ? (
          <>
            <span className="iv-name">Đang vẽ</span>
            {COLORS.map(([c, label]) => (
              <button key={c} type="button" className={`iv-sw${c === color ? " on" : ""}`} style={{ background: c }} title={label} aria-label={label} aria-pressed={c === color} onClick={() => setColor(c)} />
            ))}
            {WIDTHS.map(([w, label]) => (
              <button key={w} type="button" className={`iv-wd${w === width ? " on" : ""}`} title={label} aria-label={label} aria-pressed={w === width} onClick={() => setWidth(w)}>
                <i style={{ width: w + 2, height: w + 2 }} />
              </button>
            ))}
            <span className="iv-sp" />
            <button type="button" className="iv-tb" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}><Icon d="M3 7v6h6M21 17a9 9 0 0 0-15-6.7L3 13" />Hoàn tác</button>
            <button type="button" className="iv-tb" disabled={!strokes.length} onClick={() => setStrokes([])}>Xoá nét</button>
            <button type="button" className="iv-tb" onClick={() => { setStrokes([]); setDrawing(false); }}>Huỷ</button>
            <button type="button" className="iv-tb pri" onClick={strokes.length ? finish : () => setDrawing(false)}><Icon d="M20 6 9 17l-5-5" />Xong</button>
          </>
        ) : (
          <>
            <span className="iv-name">{name}{size ? ` - ${size[0]}×${size[1]}` : ""}</span>
            <button type="button" className="iv-tb" title="Thu nhỏ" aria-label="Thu nhỏ" onClick={() => step(1 / 1.25)}><Icon d="m21 21-4.3-4.3M8 11h6M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z" /></button>
            <span className="iv-zv">{zoom === "fit" ? "Vừa" : `${Math.round(scale * 100)}%`}</span>
            <button type="button" className="iv-tb" title="Phóng to" aria-label="Phóng to" onClick={() => step(1.25)}><Icon d="m21 21-4.3-4.3M11 8v6M8 11h6M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z" /></button>
            <button type="button" className="iv-tb" onClick={() => setZoom("fit")}>Vừa khung</button>
            <button type="button" className="iv-tb" onClick={() => setZoom(1)}>100%</button>
            <span className="iv-sp" />
            {canDraw && onSaveDrawn && <button type="button" className="iv-tb pri" onClick={() => setDrawing(true)}><Icon d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />Vẽ lên ảnh</button>}
            <button type="button" className="iv-tb" title="Đóng (Esc)" aria-label="Đóng" onClick={onClose}><Icon d="M18 6 6 18M6 6l12 12" /></button>
          </>
        )}
      </div>
      <div ref={frame} className={`iv-view${zoom === "fit" ? " fit" : ""}`} onWheel={(e) => !drawing && step(e.deltaY < 0 ? 1.25 : 1 / 1.25)}>
        <div className={`iv-cv${drawing ? " draw" : ""}`} style={size ? { width: size[0] * scale, height: size[1] * scale } : undefined}>
          <img ref={img} src={src} alt={name} draggable={false} onLoad={(e) => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} />
          {size && (
            <canvas
              ref={ink}
              width={size[0]}
              height={size[1]}
              onPointerDown={(e) => {
                if (!drawing) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                live.current = { color, width: lineW, points: [at(e)] };
                setStrokes((s) => [...s, live.current!]);
              }}
              onPointerMove={(e) => {
                if (!live.current) return;
                live.current.points.push(at(e));
                paint([...strokes.slice(0, -1), live.current]);
              }}
              onPointerUp={() => {
                if (!live.current) return;
                const done = { ...live.current, points: [...live.current.points] };
                live.current = null;
                setStrokes((s) => [...s.slice(0, -1), done]);
              }}
            />
          )}
        </div>
      </div>
      <div className="iv-st">{drawing ? "Vẽ bằng chuột hoặc ngón tay. Bấm Xong để lưu nét vẽ vào chính ảnh này." : "Cuộn chuột hoặc bấm ± để đổi mức phóng."}</div>
    </div>
  );
}
