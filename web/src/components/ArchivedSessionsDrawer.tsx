import { useState } from "react";
import { agents, type Session } from "../fixtures/data";
import { AgentMark, Btn, Dot } from "./ui";
import { WsLabel } from "./Workspace";

export interface ArchivedSessionsDrawerProps {
  sessions: Session[];
  count: number;
  open: boolean;
  onToggle: () => void;
  onRestore: (uid: string) => Promise<void>;
  onCloseOne: (uid: string) => Promise<void>;
  onCloseAll: () => Promise<void>;
}

/**
 * Collapsible drawer below the active board for archived (`idle`) sessions,
 * letting the user restore a session back to the board or close it permanently.
 */
export function ArchivedSessionsDrawer({
  sessions,
  count,
  open,
  onToggle,
  onRestore,
  onCloseOne,
  onCloseAll,
}: ArchivedSessionsDrawerProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  if (count <= 0 && sessions.length === 0) return null;
  const shownCount = Math.max(count, sessions.length);

  return (
    <section
      aria-label="Phiên đã lưu trữ"
      className="overflow-hidden rounded-lg border border-bt-line bg-bt-chrome"
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className="flex min-h-11 md:min-h-9 cursor-pointer flex-wrap items-center gap-2 bg-bt-raised px-3 py-1.5 transition-colors hover:bg-bt-hover"
      >
        <span className="text-bt-sm font-semibold text-bt-ink2">
          {open ? "▾" : "▸"} Đã lưu trữ ({shownCount} phiên đã xong)
        </span>
        <span className="hidden text-bt-sm text-bt-mute md:inline">
          Ẩn khỏi bảng chính - có thể khôi phục khi cần
        </span>
        {open && sessions.length > 0 && (
          <div className="ml-auto flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {confirmAll ? (
              <>
                <Btn
                  kind="danger"
                  disabled={busyId !== null}
                  onClick={async () => {
                    setBusyId("__all__");
                    try {
                      await onCloseAll();
                    } finally {
                      setBusyId(null);
                      setConfirmAll(false);
                    }
                  }}
                >
                  {busyId === "__all__" ? "Đang đóng…" : `Xác nhận đóng ${sessions.length} phiên`}
                </Btn>
                <Btn onClick={() => setConfirmAll(false)}>Huỷ</Btn>
              </>
            ) : (
              <Btn kind="danger" disabled={busyId !== null} onClick={() => setConfirmAll(true)}>
                Đóng hẳn {sessions.length} phiên lưu trữ
              </Btn>
            )}
          </div>
        )}
      </div>

      {open && (
        <div className="divide-y divide-bt-line border-t border-bt-line">
          {sessions.length === 0 ? (
            <div className="px-3 py-3 text-bt-sm text-bt-mute">Đang tải danh sách phiên đã lưu trữ…</div>
          ) : (
            sessions.map((s) => {
              const busy = busyId === s.uid || busyId === "__all__";
              return (
                <div
                  key={s.uid}
                  className="flex flex-wrap items-center gap-2 px-3 py-2 text-bt-sm transition-colors hover:bg-bt-hover md:flex-nowrap md:gap-3"
                >
                  <Dot status="standby" />
                  <AgentMark id={s.agent} />
                  <span className="shrink-0 font-semibold text-bt-ink">
                    {agents[s.agent].name}
                    {s.accountLabel ? ` - ${s.accountLabel}` : ""}
                  </span>
                  <span className="min-w-0 shrink-0 truncate text-bt-sm text-bt-mute">
                    <WsLabel dir={s.dir} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-bt-mute" title={s.summary}>
                    {s.summary}
                  </span>
                  {s.since && <span className="shrink-0 text-bt-xs text-bt-mute2">xong {s.since}</span>}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Btn
                      disabled={busy}
                      onClick={async () => {
                        setBusyId(s.uid);
                        try {
                          await onRestore(s.uid);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      Khôi phục
                    </Btn>
                    <Btn
                      kind="danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusyId(s.uid);
                        try {
                          await onCloseOne(s.uid);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      Đóng
                    </Btn>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
