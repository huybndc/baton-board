import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { createChat } from "../lib/chatApi";
import { agents, type AgentId } from "../fixtures/data";
import {
  DEFAULT_ACCOUNT,
  accountName,
  autoPick,
  blockOf,
  blockText,
  blockWithReset,
  fullName,
  loginsOf,
  saveSwitchNotice,
  skipName,
} from "../lib/accounts";
import { pctOf, readingNote, shownWindow, windowState, windowText } from "../lib/quickQuota";
import { isScratch, SCRATCH_CWD } from "../lib/sessionLabel";
import { startSession } from "../lib/batonApi";
import { useLive } from "../lib/liveStore";
import { AgentMark } from "../components/ui";

import { PROJECTS } from "../lib/giveWork";

export const LAUNCHERS: AgentId[] = ["claude", "antigravity", "codex", "copilot"];
const DEFAULT_CWDS = PROJECTS.map(p => p.cwd);

function shortCwdLabel(cwd: string): string {
  return cwd.replace(/^\/home\/[^/]+\/projects\//, "").replace(/^\/home\/[^/]+/, "~");
}

export interface NewSessionPrefill {
  agent?: AgentId;
  account?: string | null;
  cwd?: string;
  title?: string;
  prompt?: string;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function NewSessionModal({
  open,
  initialAgent = "claude",
  prefill = null,
  onClose,
}: {
  open: boolean;
  initialAgent?: AgentId;
  prefill?: NewSessionPrefill | null;
  onClose: () => void;
}) {
  const { connection, sessions, quotas, refresh } = useLive();
  const navigate = useNavigate();

  const [agent, setAgent] = useState<AgentId>(prefill?.agent ?? initialAgent);
  /** null = Tự chọn, "default" = agent's own login, or named accountId */
  const [account, setAccount] = useState<string | null>(prefill?.account ?? null);
  const [title, setTitle] = useState(prefill?.title ?? "");
  const [cwd, setCwd] = useState(prefill?.cwd ?? DEFAULT_CWDS[0]);
  const [prompt, setPrompt] = useState(prefill?.prompt ?? "");
  const [busy, setBusy] = useState(false);
  const [quick, setQuick] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const closeDialog = useEffectEvent(onClose);
  const dialog = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (err) alert.current?.scrollIntoView({ block: "nearest" });
  }, [err]);

  useEffect(() => {
    if (!open) return;
    setQuick(isScratch(prefill?.cwd));
    setAgent(prefill?.agent ?? initialAgent);
    setAccount(prefill?.account ?? null);
    setTitle(prefill?.title ?? "");
    setCwd(prefill?.cwd ?? DEFAULT_CWDS[0]);
    setPrompt(prefill?.prompt ?? "");
    setErr(null);
  }, [open, initialAgent, prefill]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") closeDialog();
      if (e.key !== "Tab") return;
      const controls = dialog.current?.querySelectorAll<HTMLElement>("button:enabled, input, textarea");
      if (!controls?.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open]);

  const cwdChips = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      if (s.rawCwd && !isScratch(s.rawCwd)) set.add(s.rawCwd);
    }
    for (const d of DEFAULT_CWDS) set.add(d);
    return [...set].slice(0, 6);
  }, [sessions]);

  if (!open) return null;

  const rows = loginsOf(quotas, agent);
  const auto = autoPick(quotas, agent);
  const pickedRow = account === null ? auto.use : rows.find((q) => (q.accountId ?? DEFAULT_ACCOUNT) === account) ?? null;
  const pickedBlock = pickedRow ? blockOf(pickedRow) : null;
  const blockedAll = account === null && rows.length > 0 && auto.use === null;
  const canSubmit = connection.kind === "live" && !busy && !blockedAll && !pickedBlock && (!quick || !!prompt.trim());

  const handleLaunch = async (terminal = false) => {
    if (!canSubmit) return;
    setBusy(true);
    setErr(null);
    const request = {
      agent,
      cwd: quick ? SCRATCH_CWD : cwd.trim() || "/home/dev/projects",
      ...(!quick && title.trim() ? { title: title.trim() } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      ...(account !== null ? { account } : {}),
    };
    try {
      if (!terminal) {
        const r = await createChat(request);
        onClose();
        navigate(`/chat/${encodeURIComponent(r.sessionId)}`);
        return;
      }
      const res = await startSession({ ...request, kind: "terminal" });
      if (res.skips && res.skips.length > 0) {
        const usedRow = rows.find((r) => r.accountId === (res.accountId ?? null));
        saveSwitchNotice(res.sessionId, {
          agent,
          used: usedRow ? accountName(usedRow) : (res.accountId ?? "Mặc định"),
          skipped: res.skips.map((sk) => ({ name: skipName(sk, quotas), why: blockText(sk) })),
        });
      }
      await refresh();
      onClose();
      navigate(`/session/${encodeURIComponent(res.sessionId)}?tab=terminal`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : "Thử lại sau.";
      setErr(`Không mở được ${terminal ? "Terminal" : "hộp thoại"} - ${reason}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="ln-modal-backdrop"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ln-new-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ln-modal">
        <div className="flex items-center justify-between border-b border-[var(--k-line)] px-5 py-3.5">
          <div>
            <h2 id="ln-new-modal-title" className="m-0 text-base font-bold text-[var(--k-ink-hi)]">
              Mở phiên làm việc mới
            </h2>
            <div className="mt-0.5 text-xs text-[var(--k-mute)]">
              Phiên mở dạng hộp thoại. Cần terminal thì bấm “Mở bằng Terminal” ngay trong hộp thoại.
            </div>
          </div>
          <button type="button" className="ln-btn sm ghost" onClick={onClose} aria-label="Đóng">
            ✕
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleLaunch();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleLaunch();
            }
          }}
          className="flex flex-col gap-4 p-5"
        >
          <div className="ln-session-mode" role="radiogroup" aria-label="Loại phiên">
            {["Việc trong dự án", "Hỏi nhanh"].map((label, i) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={quick === (i === 1)}
                disabled={busy}
                onClick={() => {
                  setQuick(i === 1);
                  setErr(null);
                }}
                onKeyDown={(e) => {
                  if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) {
                    e.preventDefault();
                    const next = e.currentTarget.parentElement!.querySelectorAll("button")[1 - i];
                    next.click();
                    next.focus();
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 1. Agent */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--k-mute)]">
              <span>1. Chọn agent</span>
              <span className="ln-mono font-normal">Ưu tiên: Claude › Antigravity › Codex › Copilot</span>
            </div>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {LAUNCHERS.map((id) => {
                const aRows = loginsOf(quotas, id);
                const anyBlocked = aRows.some((r) => Boolean(blockOf(r)));
                const allBlocked = aRows.length > 0 && aRows.every((r) => Boolean(blockOf(r)));
                const sub =
                  aRows.length > 1
                    ? `${aRows.length} tài khoản`
                    : aRows[0]?.expires
                      ? `Hạn ${aRows[0].expires.slice(5).split("-").reverse().join("/")}`
                      : allBlocked
                        ? "Bị chặn"
                        : "Sẵn sàng";
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setAgent(id);
                      setAccount(null);
                      setErr(null);
                    }}
                    className={`flex flex-col gap-2 rounded-lg border p-2.5 text-left transition-colors ${
                      agent === id
                        ? "border-[var(--k-accent)] bg-[var(--k-accent)]/12"
                        : "border-[var(--k-line)] bg-[var(--k-bg)] hover:border-[var(--k-line-2)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <AgentMark id={id} size="md" />
                      <span
                        className={`size-2 rounded-full ${
                          allBlocked ? "bg-[var(--k-bad)]" : anyBlocked ? "bg-[var(--k-warn)]" : "bg-[var(--k-good)]"
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                    <div>
                      <div className="text-[13px] font-semibold text-[var(--k-ink-hi)]">{agents[id].name}</div>
                      <div className="ln-mono text-[11px] text-[var(--k-mute)]">{sub}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Account */}
          {rows.length > 0 && (
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[var(--k-mute)]">
                <span>2. Chọn tài khoản</span>
                <button
                  type="button"
                  onClick={() => setAccount(null)}
                  className={`ln-badge ${account === null ? "good" : ""}`}
                >
                  {account === null ? "✓ Đang dùng: Tự chọn thoáng nhất" : "Chuyển về Tự chọn"}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {rows.map((q) => {
                  const accKey = q.accountId ?? DEFAULT_ACCOUNT;
                  const b = blockOf(q);
                  const shown = shownWindow(q);
                  const peak = pctOf(shown.state);
                  const note = readingNote(q);
                  const isAutoTarget = account === null && auto.use?.key === q.key;
                  const selected = account === accKey || isAutoTarget;
                  const fillCls =
                    b || (peak !== null && peak >= q.threshold) ? "bad" : shown.state.kind === "kept" ? "old" : peak !== null && peak >= q.threshold - 15 ? "warn" : "good";
                  const usage = [windowText("5h", windowState(q, "five")), windowText("7d", windowState(q, "week"))].filter(Boolean).join(" - ") || "Chưa có số liệu";
                  return (
                    <button
                      key={q.key}
                      type="button"
                      onClick={() => setAccount(accKey)}
                      className={`flex flex-col gap-2 rounded-lg border p-3 text-left transition-colors ${
                        selected
                          ? "border-[var(--k-accent)] bg-[var(--k-accent)]/10"
                          : b
                            ? "border-[var(--k-bad)]/40 bg-[var(--k-bg)] opacity-80"
                            : "border-[var(--k-line)] bg-[var(--k-bg)] hover:border-[var(--k-line-2)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className="truncate text-[13px] text-[var(--k-ink-hi)]">{fullName(q)}</strong>
                        {isAutoTarget ? (
                          <span className="ln-badge good">Khuyên dùng</span>
                        ) : b ? (
                          <span className="ln-badge bad">Bị chặn</span>
                        ) : (
                          <span className="ln-badge">Trần {q.threshold}%</span>
                        )}
                      </div>
                      <div className="ln-qtrack">
                        {peak !== null && <div className={`ln-qfill ${fillCls}`} style={{ width: `${Math.min(100, peak)}%` }} />}
                        <div className="ln-qcap" style={{ left: `${Math.min(99, q.threshold)}%` }} />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--k-mute)]">
                        <span className="ln-mono">{usage}</span>
                        <span className="truncate">{b ? blockWithReset(b) : "Sẵn sàng"}</span>
                      </div>
                      {note && <div className="text-[11px] text-[var(--k-mute)]">{note}</div>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {quick ? (
            <dl className="ln-scratch flex items-start gap-3 px-3 py-2 text-xs text-[var(--k-mute)]">
              <dt className="min-w-14 font-semibold leading-5">Thư mục</dt>
              <dd>
                <div className="ln-mono leading-5 text-[var(--k-ink-hi)]">{SCRATCH_CWD.replace("/home/dev", "~")}</div>
                Thư mục nháp chung, không cần chọn dự án. Tên phiên lấy từ câu hỏi.
              </dd>
            </dl>
          ) : (
            <>
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-[var(--k-mute)]">
                  <label htmlFor="ln-modal-title">3. Tên phiên (tuỳ chọn)</label>
                  <span className="font-normal">Giúp nhận diện nhanh trên lưới &amp; thanh bên</span>
                </div>
                <input
                  id="ln-modal-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="VD: Sửa thanh hạn mức, Test đăng nhập…"
                  className="ln-input w-full"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-[var(--k-mute)]">
                  <label htmlFor="ln-modal-cwd">4. Thư mục dự án / Worktree</label>
                  <span className="ln-mono font-normal">WSL Linux</span>
                </div>
                <input
                  id="ln-modal-cwd"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="/home/dev/projects/Baton"
                  className="ln-input ln-mono w-full"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {cwdChips.map((chip) => {
                    const on = cwd.trim() === chip;
                    return (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => setCwd(chip)}
                        aria-pressed={on}
                        className={`ln-mono rounded border px-2 py-0.5 text-[11px] transition-colors ${
                          on
                            ? "border-[var(--k-accent)]/60 bg-[var(--k-accent)]/15 text-[var(--k-ink-hi)]"
                            : "border-[var(--k-line)] bg-[var(--k-bg)] text-[var(--k-mute)] hover:border-[var(--k-line-2)] hover:text-[var(--k-ink-hi)]"
                        }`}
                      >
                        {shortCwdLabel(chip)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-[var(--k-mute)]">
              <label htmlFor="ln-modal-prompt">{quick ? "3. Câu hỏi" : "5. Yêu cầu mở đầu (tuỳ chọn)"}</label>
              <span className="font-normal">{quick ? "Gửi ngay khi hộp thoại mở" : "Để trống nếu chỉ mở sẵn hộp thoại"}</span>
            </div>
            <textarea
              id="ln-modal-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={quick ? 2 : 3}
              placeholder="VD: Đọc docs/DESIGN.md và kiểm tra lại thanh hạn mức nhiều tài khoản…"
              className="w-full resize-y rounded-lg border border-[var(--k-line-2)] bg-[var(--k-inset)] px-3 py-2 text-[13px] text-[var(--k-ink)] outline-none placeholder:text-[var(--k-mute-2)] focus:border-[var(--k-accent)]"
            />
          </div>

          {err && (
            <div ref={alert} role="alert" className="rounded-lg border border-[var(--k-bad)]/50 bg-[var(--k-bad)]/10 px-3 py-2 text-xs text-[var(--k-bad-ink)]">
              <div className="break-words">{err}</div>
              <button type="button" className="ln-btn mt-2" disabled={!canSubmit} onClick={() => void handleLaunch(true)}>
                Mở bằng Terminal
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--k-line)] pt-3">
            <div className="text-xs text-[var(--k-mute)]">
              {connection.kind !== "live" ? (
                <span className="text-[var(--k-warn)]">Đang ở chế độ mẫu — nối máy chủ Baton để khởi chạy phiên thật</span>
              ) : pickedRow && !pickedBlock ? (
                <>
                  Sẽ mở <strong className="text-[var(--k-ink-hi)]">{fullName(pickedRow)}</strong> (trần {pickedRow.threshold}%)
                </>
              ) : (
                <span className="text-[var(--k-bad)]">Tài khoản đang bị chặn — đổi tài khoản hoặc chỉnh ngưỡng trong Cài đặt</span>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" className="ln-btn ghost" onClick={onClose}>
                Huỷ
              </button>
              <button type="submit" className="ln-btn primary" disabled={!canSubmit}>
                {busy ? "Đang mở…" : "Mở hộp thoại"}
                {!busy && <span className="ml-1.5 text-[11px] font-normal opacity-70">{isMac ? "⌘↵" : "Ctrl+↵"}</span>}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
