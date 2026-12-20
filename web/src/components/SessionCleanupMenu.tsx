import { useEffect, useRef, useState } from "react";

export interface SessionCleanupMenuProps {
  idleCount: number;
  archivedCount: number;
  autoArchiveMinutes: number | null;
  disabled?: boolean;
  onCleanup: (action: "archive" | "close") => Promise<unknown>;
  onChangeAutoArchive: (minutes: number | null) => Promise<void>;
}

const AUTO_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "Tắt" },
  { value: "90", label: "90 phút" },
];

/** Archive idle sessions, close archived sessions, or adjust the idle threshold. */
export function SessionCleanupMenu({
  idleCount,
  archivedCount,
  autoArchiveMinutes,
  disabled = false,
  onCleanup,
  onChangeAutoArchive,
}: SessionCleanupMenuProps) {
  const [open, setOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmClose(false);
      return;
    }
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const run = async (action: "archive" | "close") => {
    setBusy(true);
    try {
      await onCleanup(action);
      setOpen(false);
    } finally {
      setBusy(false);
      setConfirmClose(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        data-has-archives={archivedCount > 0}
        onClick={() => setOpen((v) => !v)}
        className="ln-btn sm ln-cleanup-trigger"
      >
        <span title={`Đã lưu trữ ${archivedCount} phiên`}>Dọn phiên</span>
        <span aria-hidden="true">▾</span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute top-[calc(100%+4px)] right-0 z-30 w-72 rounded-lg border border-bt-line2 bg-bt-raised p-1.5 shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            disabled={busy || idleCount === 0}
            onClick={() => void run("archive")}
            className="flex w-full flex-col gap-0.5 rounded px-2 py-2 text-left transition-colors hover:bg-bt-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span className="text-bt-sm font-semibold text-bt-ink2">
              Lưu trữ tất cả phiên đã xong ({idleCount})
            </span>
            <span className="text-bt-xs text-bt-mute">
              Ẩn khỏi bảng chính, vẫn giữ tmux để mở lại khi cần
            </span>
          </button>

          {confirmClose ? (
            <div className="mt-1 flex items-center justify-between gap-2 rounded border border-bt-err/50 bg-bt-err/10 px-2 py-2">
              <span className="min-w-0 flex-1 text-bt-xs leading-snug font-semibold text-bt-err">
                Đóng hẳn {archivedCount} phiên đã lưu trữ?
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run("close")}
                  className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded bg-bt-err px-2 text-bt-xs font-semibold text-bt-ink2 hover:brightness-110 disabled:opacity-50"
                >
                  {busy ? "…" : "Xác nhận"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmClose(false)}
                  className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded border border-bt-line2 px-2 text-bt-xs text-bt-ink hover:bg-bt-hover"
                >
                  Huỷ
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled={busy || archivedCount === 0}
              onClick={() => setConfirmClose(true)}
              className="flex w-full flex-col gap-0.5 rounded px-2 py-2 text-left transition-colors hover:bg-bt-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span className="text-bt-sm font-semibold text-bt-err">
                Đóng hẳn {archivedCount} phiên đã lưu trữ
              </span>
              <span className="text-bt-xs text-bt-mute">
                Chỉ đóng phiên đã lưu trữ và đã dừng hẳn.
              </span>
            </button>
          )}

          <div className="my-1.5 h-px bg-bt-line" />

          <label className="flex items-center justify-between gap-2 px-2 py-1.5 text-bt-sm text-bt-ink">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>Tự lưu trữ phiên con</span>
              <span className="text-bt-xs text-bt-mute">Giữ nhạc trưởng và phiên bạn mở</span>
            </span>
            <select
              aria-label="Tự lưu trữ phiên con"
              disabled={busy}
              value={autoArchiveMinutes ? String(autoArchiveMinutes) : ""}
              onChange={(e) => {
                const v = e.target.value ? Number(e.target.value) : null;
                void onChangeAutoArchive(v);
              }}
              className="h-6 shrink-0 rounded border border-bt-line2 bg-bt-term px-1.5 text-bt-sm text-bt-ink2 outline-none focus:border-bt-accent"
            >
              {autoArchiveMinutes && !AUTO_OPTIONS.some(opt => opt.value === String(autoArchiveMinutes)) && <option value={autoArchiveMinutes}>{autoArchiveMinutes} phút</option>}
              {AUTO_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
