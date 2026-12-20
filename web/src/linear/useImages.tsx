import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject, type DragEvent } from "react";
import { imageProblem, IMAGE_TYPES, MAX_IMAGES, uploadImage } from "../lib/chatImages";
import { ImageViewer } from "./ImageViewer";
import "./chat.css";

export type Attachment = { key: string; name: string; path: string; url: string; label: string };
type Viewer = { src: string; name: string; draw: boolean; from: string | null };

/** Safari/macOS đôi khi chỉ đưa ảnh dán qua items, hoặc file không có type. */
export function imagesIn(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const isImg = (f: File) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(f.name);
  const fromFiles = [...dt.files].filter(isImg);
  if (fromFiles.length) return fromFiles;
  return [...dt.items].filter((i) => i.kind === "file" && i.type.startsWith("image/")).flatMap((i) => i.getAsFile() ?? []);
}

// Uploads belong to the recipient even if the composer unmounts before the response.
function createImageDraft() {
  let state = { shots: [] as Attachment[], uploading: 0, err: null as string | null };
  const listeners = new Set<() => void>();
  return {
    snapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      listeners.forEach(listener => listener());
    },
  };
}
const drafts = new Map<string, ReturnType<typeof createImageDraft>>();
function imageDraft(key?: string) {
  if (!key) return createImageDraft();
  const draft = drafts.get(key) ?? createImageDraft();
  drafts.set(key, draft);
  return draft;
}

export function useImages(key?: string, scope?: RefObject<HTMLDivElement | null>, enabled = true) {
  const draft = useMemo(() => imageDraft(key), [key]);
  const { shots, uploading, err } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const setErr = (err: string | null) => draft.update({err});
  const [dragging, setDragging] = useState(false);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const add = (list: File[], replace?: string | null) => {
    if (!enabled) return;
    const {shots, uploading} = draft.snapshot();
    const room = MAX_IMAGES - shots.length - uploading + (replace ? 1 : 0);
    if (list.length > room) setErr(`Tối đa ${MAX_IMAGES} ảnh cho một tin nhắn.`);
    for (const f of list.slice(0, Math.max(0, room))) {
      const bad = imageProblem(f);
      if (bad) { setErr(bad); continue; }
      draft.update({uploading: draft.snapshot().uploading + 1});
      uploadImage(f).then(u => {
        const next = [...draft.snapshot().shots];
        const index = next.findIndex(x => x.key === replace);
        if (replace && index < 0) return;
        const photo = {key: u.name, name: u.name, path: u.path, url: URL.createObjectURL(f), label: f.name || "ảnh dán"};
        if (index < 0) next.push(photo);
        else { URL.revokeObjectURL(next[index].url); next[index] = photo; }
        draft.update({shots: next, err: null});
      }, e => setErr(e instanceof Error ? e.message : "Không tải ảnh lên được"))
        .finally(() => draft.update({uploading: draft.snapshot().uploading - 1}));
    }
  };
  const drop = (key: string) => {
    const current = draft.snapshot().shots;
    const photo = current.find(x => x.key === key);
    if (photo) URL.revokeObjectURL(photo.url);
    draft.update({shots: current.filter(x => x.key !== key)});
  };
  const clear = () => {
    for (const photo of draft.snapshot().shots) URL.revokeObjectURL(photo.url);
    draft.update({shots: []});
  };

  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  pasteRef.current = (e) => {
    if (!enabled || e.defaultPrevented || (scope && !scope.current?.contains(e.target as Node))) return;
    const f = imagesIn(e.clipboardData);
    if (!f.length) return;
    e.preventDefault();
    add(f);
  };
  useEffect(() => {
    const h = (e: ClipboardEvent) => pasteRef.current(e);
    window.addEventListener("paste", h);
    return () => window.removeEventListener("paste", h);
  }, []);

  const dropZone = {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setDragging(true);
      }
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      add(imagesIn(e.dataTransfer));
    },
  };
  return { shots, uploading, err, setErr, dragging, viewer, setViewer, picker, add, drop, clear, dropZone };
}

export type Images = ReturnType<typeof useImages>;

export const ImgIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
  </svg>
);

/** Error strip and thumbnails above the input. */
export function ImageStrip({ img }: { img: Images }) {
  const { shots, uploading, err, setErr, setViewer, drop } = img;
  return (
    <>
      {err && <div className="ch-imgerr" role="alert">{err}<button type="button" onClick={() => setErr(null)}>Đóng</button></div>}
      {(shots.length > 0 || uploading > 0) && (
        <div className="ch-thumbs">
          {shots.map((g) => (
            <div key={g.key} className="ch-at">
              <button type="button" className="ch-atimg" title="Bấm để phóng to" onClick={() => setViewer({ src: g.url, name: g.label, draw: false, from: g.key })}><img src={g.url} alt={g.label} /></button>
              <button type="button" className="ch-atx" aria-label="Bỏ ảnh" onClick={() => drop(g.key)}>×</button>
              <button type="button" className="ch-atpen" onClick={() => setViewer({ src: g.url, name: g.label, draw: true, from: g.key })}>Vẽ</button>
            </div>
          ))}
          {uploading > 0 && <div className="ch-at ch-atwait">Đang tải…</div>}
        </div>
      )}
    </>
  );
}

/** Button plus hidden file input. */
export function AttachButton({ img }: { img: Images }) {
  return (
    <>
      <button type="button" className="ch-attach" title="Chọn ảnh từ máy" aria-label="Chọn ảnh từ máy" onClick={() => img.picker.current?.click()}><ImgIcon /></button>
      <input ref={img.picker} type="file" accept={IMAGE_TYPES.join(",")} multiple hidden onChange={(e) => { img.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </>
  );
}

export function ImageViewerHost({ img }: { img: Images }) {
  const { viewer, setViewer, add } = img;
  if (!viewer) return null;
  return (
    <ImageViewer
      src={viewer.src}
      name={viewer.name}
      startDrawing={viewer.draw}
      onClose={() => setViewer(null)}
      onSaveDrawn={(blob, name) => {
        const from = viewer.from;
        setViewer(null);
        add([new File([blob], name, { type: "image/png" })], from);
      }}
    />
  );
}
