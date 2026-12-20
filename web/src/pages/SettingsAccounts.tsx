// Cài đặt > Tài khoản: each agent's logins in the order "Tự chọn" tries them, their quota,
// threshold and Standby, and adding (with a login pane), re-ordering and removing accounts.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { agents, type AgentId, type Quota } from "../fixtures/data";
import {
  accountBusy,
  addAccount,
  ApiError,
  checkAccount,
  closeSession,
  deleteAccount,
  fetchTerminalScreen,
  openAccountLogin,
  logoutAccount,
  patchAccount,
  reorderAccounts,
  sendTerminalReply,
  type AccountBusy,
  type AccountCheck,
  type PendingAccountRow,
} from "../lib/batonApi";
import { accountName, autoPick, blockOf, blockText, fullName } from "../lib/accounts";
import { useLive } from "../lib/liveStore";
import { pctOf, readingNote, windowState, type WindowState } from "../lib/quickQuota";
import { AnsiTerminal } from "../components/AnsiTerminal";
import { AgentMark, Banner, Bar, Btn, Icon } from "../components/ui";

const ORDER: AgentId[] = ["claude", "antigravity", "codex", "copilot"];
const input = "h-11 rounded-md border border-bt-line2 bg-bt-term px-2 text-bt-md md:h-7 md:text-bt-sm";
const sectionLabel = "text-bt-xs font-semibold uppercase tracking-[0.06em] text-bt-mute";
const danger = "inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md bg-bt-err px-3 text-bt-sm font-semibold text-[var(--k-on-black)] md:h-6";
const cols = "md:grid-cols-[40px_minmax(0,1fr)_minmax(118px,180px)_76px_64px_160px]";
const cap = (agent: AgentId) => (agent === "codex" ? 80 : 100);
const msg = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** One row of the list: a login the core knows, or one added but not logged in yet. */
type Row = { kind: "login"; q: Quota } | { kind: "pending"; p: PendingAccountRow };
const rowId = (r: Row): string => (r.kind === "pending" ? r.p.accountId : (r.q.accountId ?? "default"));
const rowKey = (r: Row): string => (r.kind === "pending" ? r.p.key : r.q.key);

/** The account a dialog is about. */
interface Target {
  agent: AgentId;
  id: string;
  label: string;
  home: string | null;
  quotaLimited: boolean;
}
const targetOf = (r: Row): Target =>
  r.kind === "pending"
    ? { agent: r.p.agent, id: r.p.accountId, label: r.p.label, home: r.p.home, quotaLimited: r.p.quotaLimited }
    : { agent: r.q.agent, id: r.q.accountId ?? "default", label: accountName(r.q), home: r.q.account?.home ?? null, quotaLimited: r.q.account?.quotaLimited ?? false };

type Dialog = { kind: "add"; agent: AgentId } | { kind: "login"; t: Target } | { kind: "delete" | "logout"; t: Target } | null;

/** Same id rule as the core (`Acc C` → `acc-c`), for showing the folder before it exists. */
function idFromLabel(label: string): string {
  const s = label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return s && s !== "default" ? s : "acc";
}

/* ───────── list ───────── */

function Badge({ own, onClick, disabled }: { own: boolean; onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title="Bấm để đổi Hạn chế quota / Của tôi"
      className={`shrink-0 rounded border px-1.5 text-bt-xs font-semibold leading-4 ln-account-kind ${own ? "border-bt-line2 text-bt-mute" : "is-quotaLimited border-bt-warn/60 bg-bt-warn/10 text-bt-warn"}`}
    >
      {own ? "Của tôi" : "Hạn chế quota"}
    </button>
  );
}

function Grip() {
  return (
    <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">
      {[3, 8, 13].flatMap((y) => [3, 9].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.25" />))}
    </svg>
  );
}

function LoginLine({ r }: { r: Row }) {
  if (r.kind === "pending") {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-bt-sm">
        <span className="size-2 shrink-0 rounded-full bg-bt-warn" />
        <span className="shrink-0 text-bt-warn">Đăng nhập dở - chưa dùng được</span>
      </div>
    );
  }
  const q = r.q;
  const state = q.account?.loginState ?? "unknown";
  const blocked = Boolean(blockOf(q));
  const who =
    q.agent === "copilot"
      ? q.expires
        ? `Hạn dùng ${q.expires}`
        : ""
      : [q.account?.identity?.email, q.account?.identity?.plan].filter(Boolean).join(" - ");
  const text = state === "expired" ? "Hết đăng nhập" : state === "ok" ? "Đã đăng nhập" : q.agent === "copilot" ? "Đăng nhập của CLI" : "Chưa kiểm đăng nhập";
  const tone = state === "expired" ? "text-bt-warn" : blocked ? "text-bt-err" : state === "ok" ? "text-bt-ok" : "text-bt-mute";
  const dot = state === "expired" ? "bg-bt-warn" : blocked ? "bg-bt-err" : state === "ok" ? "bg-bt-ok" : "bg-bt-line2";
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-bt-sm">
      <span className={`size-2 shrink-0 rounded-full ${dot}`} />
      <span className={`shrink-0 ${tone}`}>{text}</span>
      {who && <span className="min-w-0 truncate text-bt-mute">- {who}</span>}
    </div>
  );
}

function Window({ name, s, limit }: { name: string; s: WindowState; limit: number }) {
  const v = pctOf(s);
  const over = v !== null && v >= limit;
  return (
    <div className="grid grid-cols-[40px_1fr_52px] items-center gap-2 text-bt-xs">
      <span className="text-bt-mute">{name}</span>
      <div className={s.kind === "kept" ? "opacity-50" : undefined}>
        <Bar value={v} over={over} />
      </div>
      <span className={`text-right ${over ? "font-semibold text-bt-err" : v === null ? "text-bt-mute" : "text-bt-ink"}`}>
        {s.kind === "reset" ? "đã hồi" : v === null ? "—" : `${s.kind === "kept" ? "≥ " : ""}${v}%`}
      </span>
    </div>
  );
}

/** A number field saved on Enter or blur; Esc puts the old value back. */
function NumberField({ value, max, min = 0, label, empty = false, onSave }: { value: number | null; max: number; min?: number; label: string; empty?: boolean; onSave: (v: number | null) => Promise<void> | void }) {
  const start = value === null ? "" : String(value);
  const [v, setV] = useState(start);
  const [focused, setFocused] = useState(false);
  const skip = useRef(false);
  useEffect(() => {
    if (!focused) setV(start);
  }, [start, focused]);
  const ok = (empty && v === "") || (/^\d{1,3}$/.test(v) && +v >= min && +v <= max);
  return (
    <input
      value={v}
      placeholder="—"
      inputMode="numeric"
      aria-label={label}
      aria-invalid={!ok}
      title={ok ? undefined : `Nhập số từ ${min} đến ${max}`}
      onFocus={() => setFocused(true)}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (skip.current) {
          skip.current = false;
          return;
        }
        if (ok && v !== start) void onSave(v === "" ? null : Number(v));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          skip.current = true;
          setV(start);
          e.currentTarget.blur();
        }
      }}
      className={`${input} w-14 text-right text-bt-ink ${ok ? "" : "border-bt-err"}`}
    />
  );
}

function Usage({ r }: { r: Row }) {
  const { setManualUsage } = useLive();
  if (r.kind === "pending" || r.q.account?.loginState === "expired") return <span className="text-bt-xs text-bt-mute">Chưa đọc được hạn mức</span>;
  const q = r.q;
  if (q.agent === "claude" || q.agent === "codex")
    return (
      <div className="flex w-full flex-col gap-0.5">
        <Window name="5 giờ" s={q.source === "manual" ? { kind: "none" } : windowState(q, "five")} limit={q.threshold} />
        <Window name="Tuần" s={windowState(q, "week")} limit={q.threshold} />
        {readingNote(q) && <span className="text-bt-xs text-bt-mute">{readingNote(q)}</span>}
        {q.source === "manual" && <span className="text-bt-xs text-bt-mute">Nhập tay {q.five}%</span>}
      </div>
    );
  const manual = q.source === "manual" ? q.five : null;
  return (
    <label className="flex items-center gap-2 text-bt-xs text-bt-mute">
      Nhập tay
      <NumberField value={manual} max={100} empty label={`Đã dùng ${fullName(q)}`} onSave={(v) => setManualUsage(q.agent, v, q.accountId)} />%
      {manual === null && <span>Chưa có số liệu</span>}
    </label>
  );
}

function RowActions({ t, q, onDialog }: { t: Target; q: Quota; onDialog: (d: Dialog) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const state = q.account?.loginState ?? "unknown";
  const direct = state === "expired" || (state === "unknown" && t.agent !== "copilot");
  const items: { kind: "login" | "logout" | "delete"; label: string }[] = [];
  if (q.account?.canLogout) items.push({ kind: "logout", label: "Đăng xuất" });
  if (!direct) items.push({ kind: "login", label: "Đăng nhập lại" });
  if (q.accountId !== null) items.push({ kind: "delete", label: "Xoá tài khoản…" });

  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const name = `Thao tác - ${agents[t.agent].name} - ${t.label}`;
  return (
    <div className="relative col-span-2 flex items-center justify-end gap-2 md:col-span-1">
      {direct && <button type="button" className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-md border border-bt-line2 bg-[var(--k-selected)] px-2 text-bt-md font-semibold text-[var(--k-accent-ink)] md:min-h-7" onClick={() => onDialog({ kind: "login", t })}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M4 12h11m-4-4 4 4-4 4M14 4h6v16h-6" /></svg>Đăng nhập lại
      </button>}
      {items.length > 0 && <button type="button" ref={anchor} aria-label={name} aria-haspopup="menu" aria-expanded={open}
        className="size-11 rounded-md text-bt-mute hover:bg-bt-hover md:size-7" onClick={() => setOpen(!open)}
        onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}>•••</button>}
      {open && <div ref={menu} role="menu" aria-label={name}
        className={`absolute right-0 z-20 min-w-44 rounded-lg border border-bt-line2 bg-bt-editor p-1 shadow-md ${(anchor.current?.getBoundingClientRect().bottom ?? 0) + items.length * 32 + 12 > window.innerHeight ? "bottom-full mb-1" : "top-full mt-1"}`}
        onKeyDown={e => {
          const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
          if (e.key === "Escape" || e.key === "Tab") {
            if (e.key === "Escape") e.preventDefault();
            anchor.current?.focus();
            setOpen(false);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
          }
        }}>
        {items.map(({ kind, label }) => <button type="button" key={kind} role="menuitem" tabIndex={-1}
          className="block min-h-7 w-full rounded px-2 text-left text-bt-md hover:bg-bt-hover focus:bg-bt-hover"
          onClick={() => { anchor.current?.focus(); setOpen(false); onDialog({ kind, t }); }}>{label}</button>)}
      </div>}
    </div>
  );
}

function RowView({
  r,
  n,
  count,
  dragging,
  over,
  onMove,
  onDialog,
  dragProps,
}: {
  r: Row;
  n: number;
  count: number;
  dragging: boolean;
  over: boolean;
  onMove: (delta: number) => void;
  onDialog: (d: Dialog) => void;
  dragProps: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}) {
  const { setThreshold, setStandby, refresh } = useLive();
  const [err, setErr] = useState<string | null>(null);
  const movable = count > 1 && r.kind === "login";
  const t = targetOf(r);
  const isDefault = r.kind === "login" && r.q.accountId === null;
  const block = r.kind === "login" ? blockOf(r.q) : null;
  const expired = r.kind === "login" && r.q.account?.loginState === "expired";
  const flip = async () => {
    setErr(null);
    try {
      await patchAccount(t.agent, t.id, { quotaLimited: !t.quotaLimited });
      await refresh();
    } catch (e) {
      setErr(msg(e, "Không đổi được"));
    }
  };
  return (
    <div
      {...dragProps}
      data-account-row={rowKey(r)}
      tabIndex={movable ? 0 : undefined}
      onKeyDown={(e) => {
        if (!movable || !e.altKey) return;
        if (e.key === "ArrowUp") (e.preventDefault(), onMove(-1));
        if (e.key === "ArrowDown") (e.preventDefault(), onMove(1));
      }}
      aria-label={`${n}. ${fullName({ agent: t.agent, accountId: isDefault ? null : t.id, accountLabel: isDefault ? null : t.label })}`}
      className={`relative grid grid-cols-[1fr_auto] items-center gap-3 border-t border-bt-line px-3 py-3 outline-none focus-visible:ring-1 focus-visible:ring-bt-accent md:py-2 ${cols} ${
        dragging ? "z-10 translate-x-4 cursor-grabbing rounded-md border border-bt-accent bg-bt-hover shadow-[0_8px_24px_rgba(0,0,0,0.6)]" : ""
      } ${over ? "border-t-2 border-t-bt-accent" : ""}`}
    >
      <div className={`hidden items-center gap-2 md:flex ${movable ? "cursor-grab text-bt-mute" : "text-bt-line2"}`} title={movable ? "Kéo để đổi thứ tự (bàn phím: Alt + ↑ ↓)" : undefined}>
        <Grip />
        <span className="text-bt-xs">{n}</span>
      </div>
      <div className="col-span-2 min-w-0 md:col-span-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-bt-xs text-bt-mute md:hidden">{n}</span>
          <span className="truncate font-semibold text-bt-ink2">{t.label}</span>
          {r.kind === "pending" || r.q.account ? <Badge own={!t.quotaLimited} onClick={() => void flip()} /> : null}
          {isDefault && <span className="whitespace-nowrap text-bt-sm text-bt-mute">Của CLI</span>}
          {movable && (
            <span className="ml-auto flex gap-1 md:hidden">
              <button type="button" aria-label="Đưa lên" disabled={n === 1} onClick={() => onMove(-1)} className="size-11 rounded-md border border-bt-line2 text-bt-mute disabled:opacity-40">
                ↑
              </button>
              <button type="button" aria-label="Đưa xuống" disabled={n === count} onClick={() => onMove(1)} className="size-11 rounded-md border border-bt-line2 text-bt-mute disabled:opacity-40">
                ↓
              </button>
            </span>
          )}
        </div>
        <LoginLine r={r} />
        {block && !expired && <div className="text-bt-xs text-bt-err">Phiên mới bỏ qua: {blockText(block)}</div>}
        {err && <div className="text-bt-xs text-bt-err">{err}</div>}
      </div>
      <div className="col-span-2 md:col-span-1">
        <Usage r={r} />
      </div>
      {r.kind === "pending" ? (
        <div className="col-span-2 flex justify-end gap-2 md:col-span-3">
          <Btn kind="primary" onClick={() => onDialog({ kind: "login", t })}>
            Đăng nhập tiếp
          </Btn>
          <Btn kind="danger" onClick={() => onDialog({ kind: "delete", t })}>
            Huỷ, xoá
          </Btn>
        </div>
      ) : (
        <>
          <label className="flex items-center gap-1 text-bt-sm text-bt-mute">
            <span className="md:hidden">Ngưỡng</span>
            <NumberField value={r.q.threshold} min={1} max={cap(r.q.agent)} label={`Ngưỡng ${t.label}`} onSave={async (v) => { if (v !== null) await setThreshold(r.q.agent, v, r.q.accountId); }} />%
          </label>
          <label className="flex min-h-11 items-center justify-end gap-2 text-bt-sm md:min-h-7 md:justify-center">
            <input type="checkbox" checked={r.q.standby} onChange={(e) => void setStandby(r.q.agent, e.target.checked, r.q.accountId)} className="size-4" aria-label={`Standby ${t.label}`} />
            <span className="md:hidden">Standby</span>
          </label>
          <RowActions t={t} q={r.q} onDialog={onDialog} />
        </>
      )}
    </div>
  );
}

function AgentSection({ agent, rows, onDialog }: { agent: AgentId; rows: Row[]; onDialog: (d: Dialog) => void }) {
  const { refresh } = useLive();
  const [local, setLocal] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ before: string[]; moved: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const listed = rows.filter((r) => r.kind === "login");
  const pending = rows.filter((r) => r.kind === "pending");
  const serverOrder = listed.map(rowId);
  const order = local && local.length === serverOrder.length && local.every((id) => serverOrder.includes(id)) ? local : serverOrder;
  const byId = new Map(listed.map((r) => [rowId(r), r]));
  const shown = [...order.map((id) => byId.get(id)!).filter(Boolean), ...pending];

  const save = async (next: string[], moved: string) => {
    if (next.join() === order.join()) return;
    const before = order;
    setLocal(next);
    setErr(null);
    try {
      await reorderAccounts(agent, next);
      setUndo({ before, moved });
      await refresh();
    } catch (e) {
      setLocal(null);
      setErr(msg(e, "Không lưu được thứ tự"));
    }
  };
  const move = (id: string, delta: number) => {
    const i = order.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    void save(next, id);
  };
  const dropOn = (target: string) => {
    if (!drag || drag === target) return;
    const next = order.filter((x) => x !== drag);
    next.splice(next.indexOf(target), 0, drag);
    void save(next, drag);
  };
  const movedName = undo ? (byId.get(undo.moved) ? targetOf(byId.get(undo.moved)!).label : undo.moved) : "";

  return (
    <section className="rounded-lg border border-bt-line">
      <header className="flex min-h-11 items-center gap-2 rounded-t-lg bg-bt-raised px-3 md:min-h-8">
        <AgentMark id={agent} size="md" />
        <span className="font-semibold text-bt-ink2">{agents[agent].name}</span>
        <span className="text-bt-sm text-bt-mute">{agent === "copilot" ? "Baton chỉ dùng 1 tài khoản" : `${listed.length} tài khoản`}</span>
        {agent !== "copilot" && (
          <button type="button" onClick={() => onDialog({ kind: "add", agent })} className="ml-auto h-11 rounded px-2 text-bt-sm text-bt-run hover:bg-bt-hover md:h-6">
            + Thêm
          </button>
        )}
      </header>
      {shown.map((r, i) => {
        const id = rowId(r);
        const movable = r.kind === "login" && listed.length > 1;
        return (
          <RowView
            key={rowKey(r)}
            r={r}
            n={i + 1}
            count={r.kind === "login" ? listed.length : shown.length}
            dragging={drag === id}
            over={over === id && drag !== id}
            onMove={(d) => move(id, d)}
            onDialog={onDialog}
            dragProps={
              movable
                ? {
                    draggable: true,
                    onDragStart: (e) => {
                      e.dataTransfer.effectAllowed = "move";
                      setDrag(id);
                    },
                    onDragEnd: () => {
                      setDrag(null);
                      setOver(null);
                    },
                    onDragOver: (e) => {
                      if (!drag) return;
                      e.preventDefault();
                      setOver(id);
                    },
                    onDrop: (e) => {
                      e.preventDefault();
                      dropOn(id);
                      setDrag(null);
                      setOver(null);
                    },
                  }
                : {}
            }
          />
        );
      })}
      {undo && (
        <div role="status" className="flex flex-wrap items-center gap-2 border-t border-bt-line bg-bt-raised px-3 py-2 text-bt-sm text-bt-ink2">
          <span>Đã lưu thứ tự: “{movedName}” đứng thứ {order.indexOf(undo.moved) + 1}. Phiên mới “Tự chọn” thử theo thứ tự này.</span>
          <span className="flex gap-2 md:ml-auto">
            <Btn
              onClick={() => {
                const before = undo.before;
                setUndo(null);
                void save(before, undo.moved).then(() => setUndo(null));
              }}
            >
              Hoàn tác
            </Btn>
            <Btn onClick={() => setUndo(null)}>Đóng</Btn>
          </span>
        </div>
      )}
      {drag && (
        <div className="border-t border-bt-accent bg-bt-raised px-3 py-2 text-bt-sm text-bt-ink2">
          Đang kéo “{byId.get(drag) ? targetOf(byId.get(drag)!).label : drag}”: thả vào vị trí mới. Lưu ngay khi thả, có nút Hoàn tác.
        </div>
      )}
      {err && (
        <div className="border-t border-bt-line px-3 py-2">
          <Banner tone="err">{err}</Banner>
        </div>
      )}
    </section>
  );
}

export function AccountsTab() {
  const { quotas, pendingAccounts, configErrors, connection } = useLive();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState("");
  const close = useCallback(() => setDialog(null), []);
  const complete = useCallback((message: string) => { setNotice(message); setDialog(null); }, []);

  // `?add=claude` from the new-session bar opens the add dialog once
  useEffect(() => {
    const add = params.get("add");
    if (add && ORDER.includes(add as AgentId) && add !== "copilot") {
      setDialog({ kind: "add", agent: add as AgentId });
      params.delete("add");
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const rows = useMemo(() => {
    const byAgent = new Map<AgentId, Row[]>(ORDER.map((a) => [a, []]));
    for (const q of quotas) byAgent.get(q.agent)?.push({ kind: "login", q });
    for (const p of pendingAccounts) byAgent.get(p.agent)?.push({ kind: "pending", p });
    return byAgent;
  }, [quotas, pendingAccounts]);

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="m-0 text-bt-sm text-bt-mute">Phiên mới để “Tự chọn” sẽ thử tài khoản từ trên xuống. Ngưỡng chỉ chặn mở phiên mới, không dừng phiên đang chạy.</p>
        <Btn kind="primary" disabled={connection.kind !== "live"} onClick={() => setDialog({ kind: "add", agent: "claude" })}>
          + Thêm tài khoản
        </Btn>
      </div>
      {configErrors.length > 0 && (
        <div className="mb-4">
          <Banner tone="warn">
            baton-policy.json có {configErrors.length} mục bị bỏ qua: {configErrors.join("; ")}
          </Banner>
        </div>
      )}
      <div className={`mb-2 hidden gap-3 px-3 md:grid ${cols} ${sectionLabel}`}>
        <span>#</span>
        <span>Tài khoản</span>
        <span>Hạn mức</span>
        <span>Ngưỡng</span>
        <span className="text-center">Standby</span>
        <span />
      </div>
      <div className="flex flex-col gap-3">
        {ORDER.map((agent) => (
          <AgentSection key={agent} agent={agent} rows={rows.get(agent) ?? []} onDialog={setDialog} />
        ))}
      </div>
      <div className="sr-only" role="status">{notice}</div>
      {dialog?.kind === "logout" && <LogoutDrawer t={dialog.t} onClose={close} onComplete={complete} />}
      {dialog?.kind === "add" && <AddDialog agent={dialog.agent} onClose={() => setDialog(null)} onAdded={(t) => setDialog({ kind: "login", t })} />}
      {dialog?.kind === "login" && <LoginDialog t={dialog.t} onClose={close} onComplete={complete} />}
      {dialog?.kind === "delete" && <DeleteDialog t={dialog.t} onClose={() => setDialog(null)} />}
    </>
  );
}

/* ───────── dialogs ───────── */

function Modal({ title, width, children, footer, agent, onClose }: { title: string; width: string; children: React.ReactNode; footer: React.ReactNode; agent?: AgentId; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 md:items-center md:p-6">
      <div role="dialog" aria-modal="true" aria-label={title} className={`flex max-h-[96dvh] w-full flex-col overflow-hidden rounded-t-xl border border-bt-line2 bg-bt-editor shadow-[0_16px_48px_rgba(0,0,0,0.6)] md:rounded-lg ${width}`}>
        <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-bt-line bg-bt-raised px-4">
          {agent && <AgentMark id={agent} size="md" />}
          <h2 className="m-0 text-bt-lg font-semibold text-bt-ink2">{title}</h2>
          <button type="button" aria-label="Đóng" onClick={onClose} className="ml-auto flex size-11 items-center justify-center rounded text-bt-mute hover:bg-bt-hover md:size-7">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-bt-line bg-bt-chrome px-4 py-3">{footer}</footer>
      </div>
    </div>
  );
}

function AccountDrawer({ t, title, onClose, children, footer, busy = false }: {
  t: Target; title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode; busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const foot = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const trigger = document.activeElement as HTMLElement | null;
    const fallback = trigger?.closest("[data-account-row]")?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    el.showModal();
    foot.current?.querySelector("button")?.focus();
    return () => {
      el.close();
      (trigger?.isConnected ? trigger : fallback)?.focus({ preventScroll: true });
      // The row can lose its login button in the same render that dismisses the drawer.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) fallback?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog ref={dialog} aria-labelledby="account-drawer-title" aria-describedby="account-drawer-who"
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(432px,95vw)] max-w-none flex-col border-0 border-l border-bt-line2 bg-bt-editor p-0 text-bt-ink shadow-lg open:flex backdrop:bg-black/35"
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
      onClick={e => { if (!busy && e.target === dialog.current && e.clientX < e.currentTarget.getBoundingClientRect().left) onClose(); }}
      onKeyDown={e => {
        if (e.key !== "Tab") return;
        const controls = e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, a[href]");
        const first = controls[0], last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }}>
      <header className="flex items-start gap-3 border-b border-bt-line px-5 py-4">
        <div><h2 id="account-drawer-title" className="m-0 text-bt-xl font-semibold text-bt-ink2">{title}</h2>
          <div id="account-drawer-who" className="text-bt-md text-bt-mute">{agents[t.agent].name} - {t.label} - {t.id === "default" ? "Của CLI" : t.quotaLimited ? "Tài khoản hạn chế quota" : "Của tôi"}</div></div>
        <button type="button" aria-label="Đóng" disabled={busy} onClick={onClose} className="ml-auto grid size-7 place-items-center rounded-md border border-bt-line2"><Icon name="close" size={16} /></button>
      </header>
      <article className="min-h-0 flex-1 overflow-auto p-5">{children}</article>
      <footer ref={foot} className="flex justify-end gap-2 border-t border-bt-line bg-bt-chrome px-5 py-4">{footer}</footer>
    </dialog>
  );
}

function LogoutDrawer({ t, onClose, onComplete }: { t: Target; onClose: () => void; onComplete: (s: string) => void }) {
  const { quotas, refresh } = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = quotas.find(q => q.agent === t.agent && (q.accountId ?? "default") === t.id)?.account?.activeSessions ?? 0;
  const name = `${agents[t.agent].name} - ${t.label}`;
  const submit = async () => {
    setBusy(true);
    try {
      await logoutAccount(t.agent, t.id);
      await refresh();
      onComplete(`${name} đã đăng xuất.`);
    } catch (e) { setError(msg(e, "Đăng xuất chưa thành công.")); setBusy(false); }
  };
  return <AccountDrawer t={t} title="Đăng xuất khỏi tài khoản này?" onClose={onClose} busy={busy}
    footer={<><Btn onClick={onClose} disabled={busy}>Huỷ</Btn><button type="button" className={danger} disabled={busy} onClick={() => void submit()}>{busy ? "Đang đăng xuất…" : "Đăng xuất"}</button></>}>
    <p className="mb-3">Baton sẽ xoá thông tin đăng nhập của <strong>{name}</strong>.</p>
    <p>Cài đặt và hội thoại được giữ lại. Tài khoản vẫn ở trong danh sách với trạng thái <strong>Hết đăng nhập</strong>.</p>
    {count > 0 && <div className="mt-4 bg-bt-warn/10 px-4 py-3"><strong className="block">{count} phiên đang dùng tài khoản này</strong>{count === 1 ? "Phiên đó" : "Các phiên đó"} có thể yêu cầu đăng nhập lại ở lượt tiếp theo.</div>}
    {error && <Banner tone="err">{error}</Banner>}
  </AccountDrawer>;
}

const choice = (on: boolean) => `rounded-md border ${on ? "border-bt-accent bg-bt-accent/20 font-semibold text-bt-ink2" : "border-bt-line2 text-bt-ink hover:bg-bt-hover"}`;

function AddDialog({ agent: first, onClose, onAdded }: { agent: AgentId; onClose: () => void; onAdded: (t: Target) => void }) {
  const { quotas, pendingAccounts, refresh } = useLive();
  const [agent, setAgent] = useState<AgentId>(first);
  const suggest = (a: AgentId) => `Acc ${String.fromCharCode(65 + Math.min(25, quotas.filter((q) => q.agent === a).length + pendingAccounts.filter((p) => p.agent === a).length))}`;
  const [label, setLabel] = useState(() => suggest(first));
  const [quotaLimited, setQuotaLimited] = useState(true);
  const defaultThreshold = (a: AgentId, b: boolean) => (a === "codex" ? 80 : a === "claude" && b ? 50 : 90);
  const [threshold, setThreshold] = useState(String(defaultThreshold(first, true)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pick = (a: AgentId) => {
    setAgent(a);
    setLabel(suggest(a));
    setThreshold(String(defaultThreshold(a, quotaLimited)));
  };
  const codex = agent === "codex";
  const okLabel = label.trim().length > 0 && label.trim().length <= 24;
  const okThreshold = /^\d{1,3}$/.test(threshold) && +threshold >= 1 && +threshold <= cap(agent);
  const submit = async () => {
    if (!okLabel || !okThreshold || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const a = await addAccount({ agent, label: label.trim(), quotaLimited, threshold: Number(threshold) });
      await refresh();
      onAdded({ agent, id: a.accountId, label: a.label, home: a.home, quotaLimited: a.quotaLimited });
    } catch (e) {
      setErr(msg(e, "Không thêm được tài khoản"));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Thêm tài khoản"
      width="md:max-w-[560px]"
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Huỷ</Btn>
          <Btn kind="primary" disabled={!okLabel || !okThreshold || busy} onClick={() => void submit()}>
            {busy ? "Đang tạo…" : "Mở ô đăng nhập"}
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        <div>
          <div className={`mb-2 ${sectionLabel}`}>Nhà cung cấp</div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {ORDER.map((id) => (
              <button key={id} type="button" aria-pressed={id === agent} disabled={id === "copilot"} onClick={() => pick(id)} className={`flex min-h-12 flex-col items-center justify-center gap-1 px-2 py-2 text-bt-sm disabled:opacity-40 ${choice(id === agent)}`}>
                <AgentMark id={id} size="md" />
                {agents[id].name}
                {id === "copilot" && <span className="text-bt-xs font-normal text-bt-mute">chỉ 1 tài khoản</span>}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className={`mb-2 block ${sectionLabel}`} htmlFor="acc-label">
            Nhãn
          </label>
          <input id="acc-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={24} className={`${input} w-full ${okLabel ? "" : "border-bt-err"}`} />
          <div className="mt-1 break-all text-bt-xs text-bt-mute">
            Thư mục riêng (Baton tự tạo): <span>~/.mulmoterminal/accounts/{`${agent}-${idFromLabel(label)}`}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-4">
          <div>
            <div className={`mb-2 ${sectionLabel}`}>Tài khoản của ai</div>
            <div className="flex gap-2">
              {[true, false].map((b) => (
                <button
                  key={String(b)}
                  type="button"
                  aria-pressed={quotaLimited === b}
                  onClick={() => {
                    setQuotaLimited(b);
                    setThreshold(String(defaultThreshold(agent, b)));
                  }}
                  className={`h-11 px-4 text-bt-sm md:h-7 ${choice(quotaLimited === b)}`}
                >
                  {b ? "Hạn chế quota" : "Của tôi"}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className={`mb-2 block ${sectionLabel}`} htmlFor="acc-th">
              Ngưỡng
            </label>
            <div className="flex items-center gap-1">
              <input id="acc-th" value={threshold} inputMode="numeric" onChange={(e) => setThreshold(e.target.value)} className={`${input} w-16 text-right ${okThreshold ? "" : "border-bt-err"}`} />
              <span className="text-bt-mute">%</span>
            </div>
          </div>
        </div>
        {(codex || (agent === "claude" && quotaLimited)) && (
          <Banner tone="warn">{codex ? "Codex: ngưỡng tối đa 80%, và không mở phiên khi chưa đo được hạn mức." : "Claude hạn chế quota: mặc định 50%, áp cho cả cửa sổ 5 giờ và tuần."}</Banner>
        )}
        <div className="text-bt-sm text-bt-mute">
          {codex
            ? "Thư mục mới chưa có AGENTS.md, cấu hình và MCP của tài khoản mặc định."
            : agent === "antigravity"
              ? "Thư mục mới chưa có cài đặt và hội thoại của tài khoản mặc định. Chỉ dùng được trên Linux."
              : "Thư mục mới chưa có CLAUDE.md, skills, MCP và danh sách thư mục tin cậy của tài khoản mặc định."}
        </div>
        {err && <Banner tone="err">{err}</Banner>}
      </div>
    </Modal>
  );
}

type Step = { t: string; d?: React.ReactNode };

function Steps({ items, now }: { items: Step[]; now: number }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-3 p-0">
      {items.map((s, i) => {
        const done = i < now;
        const on = i === now;
        return (
          <li key={s.t} className={`gap-2 ${on ? "flex" : "hidden md:flex"}`}>
            <span className={`flex size-5 shrink-0 items-center justify-center rounded text-bt-xs font-semibold ${done ? "bg-bt-ok/20 text-bt-ok" : on ? "bg-bt-accent text-white" : "bg-bt-line2 text-bt-mute"}`}>{done ? "✓" : i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className={`text-bt-md ${on ? "font-semibold text-bt-ink2" : "text-bt-mute"}`}>{s.t}</div>
              {on && s.d && <div className="mt-2 flex flex-col items-start gap-2 text-bt-sm text-bt-ink">{s.d}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Fact({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] gap-2 text-bt-sm">
      <span className="text-bt-mute">{k}</span>
      <span className="min-w-0 break-all text-bt-ink2">{v}</span>
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // http over Tailscale has no clipboard API: the old way
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

const shortHome = (home: string | null) => (home ?? "").replace(/^\/home\/[^/]+/, "~");

function LoginDialog({ t, onClose, onComplete }: { t: Target; onClose: () => void; onComplete: (s: string) => void }) {
  const { quotas, refresh, setManualUsage } = useLive();
  const [pane, setPane] = useState<{ id: string; command: string } | null>(null);
  const [screen, setScreen] = useState("");
  const [check, setCheck] = useState<AccountCheck | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const agent = t.agent;
  const name = agents[agent].name;
  // logging in again to an account already in the list: never offer to delete it from here
  const [wasListed] = useState(() => quotas.some((q) => q.agent === agent && (q.accountId ?? "default") === t.id));
  const checkCmd = agent === "claude" ? "claude auth status" : agent === "codex" ? "codex login status" : "agy login --status";

  const open = useCallback(async () => {
    setErr(null);
    setCheck(null);
    try {
      const r = await openAccountLogin(agent, t.id, agent === "codex" && window.matchMedia("(max-width: 767px)").matches);
      setPane({ id: r.sessionId, command: r.command });
    } catch (e) {
      setErr(msg(e, "Không mở được ô đăng nhập"));
    }
  }, [agent, t.id]);

  const runCheck = useCallback(async () => {
    try {
      const c = await checkAccount(agent, t.id);
      if (c.state === "ok") await refresh();
      setCheck(c);
    } catch (e) {
      setErr(msg(e, "Không kiểm được"));
    }
  }, [agent, t.id, refresh]);

  useEffect(() => {
    void open();
  }, [open]);

  const finished = check?.state === "ok" || check?.state === "duplicate";
  // the screen every second, the login every 5 seconds, until it is done
  useEffect(() => {
    if (!pane || finished) return;
    let stop = false;
    const tick = async () => {
      try {
        const s = await fetchTerminalScreen(pane.id, { ansi: true });
        if (!stop) setScreen(s);
      } catch {
        // pane gone: the check says failed
      }
    };
    void tick();
    const a = window.setInterval(() => void tick(), 1000);
    void runCheck();
    const b = window.setInterval(() => void runCheck(), 5000);
    return () => {
      stop = true;
      window.clearInterval(a);
      window.clearInterval(b);
    };
  }, [pane, finished, runCheck]);

  const state = check?.state ?? "waiting";
  const waiting = state === "waiting";
  const url = check?.loginUrl ?? null;
  const reply = async (body: { text?: string; key?: string; raw?: boolean }) => {
    if (!pane) return false;
    try {
      setErr(null);
      await sendTerminalReply(pane.id, body);
      return true;
    } catch (e) {
      setErr(msg(e, "Không gửi được"));
      return false;
    }
  };
  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.trim() && await reply({ text: code.trim(), raw: true })) {
      setCode(current => current === code ? "" : current);
    }
  };
  const cancel = async () => {
    setBusy(true);
    try {
      // no confirmHome: only a folder Baton made itself goes from here
      await deleteAccount(agent, t.id);
      await refresh();
      onClose();
    } catch (e) {
      setErr(msg(e, "Không xoá được"));
      setBusy(false);
    }
  };
  const done = async (first: boolean) => {
    setBusy(true);
    try {
      if (first) {
        const ids = quotas.filter((q) => q.agent === agent).map((q) => q.accountId ?? "default");
        await reorderAccounts(agent, [t.id, ...ids.filter((x) => x !== t.id)]);
      }
      if (pane) await closeSession(pane.id).catch(() => undefined);
      await refresh();
      onClose();
    } catch (e) {
      setErr(msg(e, "Không lưu được"));
      setBusy(false);
    }
  };
  const later = () => onClose();

  const copy: Step = {
    t: "Mở liên kết bằng cửa sổ ẩn danh",
    d: (
      <>
        <div className="w-full">
          <Banner tone="warn">Đừng bấm thẳng liên kết: cửa sổ thường sẽ lấy tài khoản đang đăng nhập sẵn.</Banner>
        </div>
        <Btn kind="primary" disabled={!url} onClick={() => url && void copyText(url).then(setCopied)}>
          {copied ? "Đã sao chép" : url ? "Sao chép liên kết" : "Chờ liên kết…"}
        </Btn>
        <span className="text-bt-mute">Mở cửa sổ ẩn danh (Ctrl+Shift+N), dán, đăng nhập đúng tài khoản “{t.label}”.</span>
      </>
    ),
  };
  const steps: Step[] =
    agent === "claude"
      ? [{ t: "Mở ô terminal với thư mục riêng" }, { t: "Gõ /login" }, copy, { t: "Dán mã vào ô bên dưới terminal" }, { t: "Baton tự kiểm" }]
      : agent === "antigravity"
        ? [{ t: "Mở ô terminal với thư mục riêng" }, copy, { t: "Dán mã vào ô bên dưới terminal" }, { t: "Baton tự kiểm" }]
        : [{ t: "Mở ô terminal với thư mục riêng" }, copy, { t: "Đợi trình duyệt báo xong (không cần dán mã)" }, { t: "Baton tự kiểm" }];
  const now = !pane ? 0 : agent === "claude" ? (url ? (copied ? 3 : 2) : 1) : url ? (copied ? 2 : 1) : 0;
  const row = quotas.find((q) => q.agent === agent && (q.accountId ?? "default") === t.id);
  const shownScreen = screen || (pane ? `$ ${pane.command}` : "");

  useEffect(() => {
    if (!wasListed || state !== "ok" || !pane) return;
    let active = true;
    void closeSession(pane.id).catch(() => undefined).then(() => {
      if (active) onComplete(`${name} - ${t.label} - Đã đăng nhập`);
    });
    return () => { active = false; };
  }, [wasListed, state, pane, name, t.label, onComplete]);

  if (wasListed) {
    const withCode = agent === "antigravity" || agent === "claude";
    return <AccountDrawer t={t} title="Đăng nhập lại" onClose={onClose} footer={<Btn onClick={later}>Để sau</Btn>}>
      <div className="overflow-hidden rounded-lg border border-bt-line2">
        <div className="flex items-center gap-2 border-b border-bt-line bg-bt-raised px-3 py-2 font-semibold"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3" /><path d="m6 9 3 3-3 3m6 0h5" /></svg>Ô terminal đăng nhập</div>
        <div className="h-36 overflow-auto bg-[var(--term-bg)] p-3"><AnsiTerminal raw={pane ? `$ ${pane.command}\n${screen}` : ""} fitToWidth alignBottom interactive={false} /></div>
      </div>
      <h3 className="mt-5 mb-2 text-bt-lg font-semibold text-bt-ink2">{withCode ? "Nhập mã xác nhận" : "Xác nhận trong trình duyệt"}</h3>
      <p className="text-bt-mute">Mở liên kết trong cửa sổ ẩn danh và đăng nhập bằng tài khoản {t.label}.</p>
      {url && <Btn className="mt-2" onClick={() => void copyText(url).then(setCopied)}>{copied ? "Đã sao chép" : "Sao chép liên kết"}</Btn>}
      {withCode && waiting && <form className="mt-3 flex gap-2" onSubmit={sendCode}>
        <input type="password" aria-label="Mã xác nhận" placeholder="Mã xác nhận" autoComplete="off" className={`${input} min-w-0 flex-1`} value={code} onChange={e => setCode(e.target.value)} />
        <Btn type="submit" kind="primary" disabled={!pane || !code.trim()}>Gửi mã</Btn>
      </form>}
      <div role="status" className="mt-4 border-t border-bt-line pt-3">Baton tự kiểm sau khi đăng nhập.</div>
      {state === "duplicate" && <Banner tone="warn">Email này trùng với {check?.duplicateOf?.label}.</Banner>}
      {state === "failed" && <Banner tone="err">CLI chưa xác nhận đăng nhập.</Banner>}
      {err && <Banner tone="err">{err}</Banner>}
      {(err || state === "failed" || state === "duplicate") && <Btn className="mt-2" onClick={() => void open()}>Chạy lại lệnh</Btn>}
    </AccountDrawer>;
  }

  return (
    <Modal
      agent={agent}
      title={`Đăng nhập - ${name} - ${t.label}`}
      width="md:max-w-[1120px]"
      onClose={later}
      footer={
        state === "ok" ? (
          <>
            <Btn disabled={busy} onClick={() => void done(true)}>
              Đưa lên đầu thứ tự
            </Btn>
            <Btn kind="primary" disabled={busy} onClick={() => void done(false)}>
              Xong, đóng ô
            </Btn>
          </>
        ) : state === "duplicate" ? (
          <>
            {!wasListed && (
              <Btn kind="danger" disabled={busy} onClick={() => void cancel()}>
                Huỷ và xoá thư mục
              </Btn>
            )}
            <Btn kind="primary" onClick={() => void open()}>
              Đăng nhập lại
            </Btn>
          </>
        ) : (
          <>
            {!wasListed && (
              <button type="button" disabled={busy} onClick={() => void cancel()} className="mr-auto h-11 rounded px-2 text-bt-sm text-bt-err hover:bg-bt-hover md:h-6">
                Huỷ và xoá thư mục
              </button>
            )}
            <Btn onClick={later}>Để sau</Btn>
            {state === "failed" ? (
              <Btn kind="primary" onClick={() => void open()}>
                Chạy lại lệnh
              </Btn>
            ) : (
              <Btn kind="primary" onClick={() => void runCheck()}>
                Kiểm ngay
              </Btn>
            )}
          </>
        )
      }
    >
      <div className="flex flex-col md:h-[560px] md:flex-row">
        <div className="order-2 flex min-w-0 flex-1 flex-col md:order-1">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-bt-line bg-bt-raised px-3 text-bt-sm">
            <span className={`size-2 rounded-full ${state === "failed" || state === "duplicate" ? "bg-bt-err" : state === "ok" ? "bg-bt-ok" : "bt-dot-review"}`} />
            <span className="font-semibold text-bt-ink2">Ô đăng nhập</span>
            <span className="text-bt-mute">{state === "failed" ? "đã thoát" : finished ? "đã xong" : "đang chờ bạn"}</span>
          </div>
          <div className="h-44 overflow-hidden p-3 md:h-auto md:min-h-0 md:flex-1" style={{ backgroundColor: "var(--term-bg)" }}>
            <AnsiTerminal raw={shownScreen} fitToWidth alignBottom interactive={false} />
          </div>
          {waiting && pane && (
            <div className="shrink-0 border-t border-bt-line bg-bt-chrome p-3">
              {agent !== "codex" && (
                <form
                  className="mb-2 flex gap-2"
                  onSubmit={sendCode}
                >
                  <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Dán mã đăng nhập" aria-label="Mã đăng nhập" className={`${input} min-w-0 flex-1 font-mono`} />
                  <Btn type="submit" kind="primary" disabled={!code.trim()}>
                    Gửi
                  </Btn>
                </form>
              )}
              <div className="flex flex-wrap gap-2">
                {agent === "claude" && <Btn onClick={() => void reply({ text: "/login" })}>Gửi /login</Btn>}
                {(
                  [
                    ["↑", "up"],
                    ["↓", "down"],
                    ["Enter", "enter"],
                    ["Esc", "escape"],
                  ] as const
                ).map(([k, key]) => (
                  <Btn key={k} onClick={() => void reply({ key })}>
                    {k}
                  </Btn>
                ))}
              </div>
            </div>
          )}
        </div>
        <aside className="order-1 shrink-0 overflow-auto border-bt-line p-4 md:order-2 md:w-90 md:border-l">
          {err && (
            <div className="mb-3">
              <Banner tone="err">{err}</Banner>
            </div>
          )}
          {waiting && (
            <>
              <Steps items={steps} now={now} />
              <div className="mt-3 flex items-center gap-2 border-t border-bt-line pt-3 text-bt-sm text-bt-mute">
                <span className="bt-dot-running size-2 shrink-0 rounded-full" />
                <span>
                  Chờ đăng nhập. Tự kiểm mỗi 5 giây:
                  <br />
                  <span className="font-mono">{checkCmd}</span>
                </span>
              </div>
            </>
          )}
          {state === "ok" && check && (
            <div className="flex flex-col gap-3">
              <div className="rounded-lg border border-bt-ok/40 bg-bt-ok/10 p-4">
                <div className="text-bt-lg font-semibold text-bt-ok">✓ Đã đăng nhập</div>
                <div className="text-bt-sm text-bt-ink">Đã thêm vào danh sách {name}, đứng cuối.</div>
              </div>
              {check.identity.email && <Fact k="Email" v={check.identity.email} />}
              {check.identity.plan && <Fact k="Gói" v={check.identity.plan} />}
              <Fact k="Loại" v={`${t.quotaLimited ? "Hạn chế quota" : "Của tôi"} - ngưỡng ${row?.threshold ?? "—"}%`} />
              <Fact k="Thư mục" v={<span>{shortHome(t.home)}</span>} />
              {agent === "claude" && (
                <>
                  <div className="border-t border-bt-line pt-3 text-bt-sm text-bt-mute">
                    Hạn mức Claude chỉ hiện sau lượt trả lời đầu tiên. Từ giờ tới đó tài khoản vẫn mở được. Biết số hiện tại thì nhập để Baton chặn đúng:
                  </div>
                  <label className="flex items-center gap-2 text-bt-sm text-bt-mute">
                    Đã dùng
                    <NumberField value={null} max={100} empty label="Đã dùng (%)" onSave={(v) => setManualUsage(agent, v, t.id)} />% (tuỳ chọn)
                  </label>
                </>
              )}
            </div>
          )}
          {state === "duplicate" && check && (
            <div className="flex flex-col gap-3">
              <Banner tone="err">
                Email này trùng với “{check.duplicateOf ? fullName(quotas.find((q) => q.key === check.duplicateOf!.key) ?? { agent, accountId: null, accountLabel: null }) : name}”. Hai dòng sẽ chung một hạn mức, ngưỡng không bảo vệ được gì.
              </Banner>
              <Fact k="Vừa nhận" v={check.identity.email ?? "—"} />
              <div className="text-bt-sm text-bt-mute">Thường do mở liên kết ở cửa sổ thường. Chưa thêm vào danh sách. Bấm “Đăng nhập lại” rồi mở liên kết bằng cửa sổ ẩn danh.</div>
            </div>
          )}
          {state === "failed" && (
            <div className="flex flex-col gap-3">
              <Banner tone="err">Chưa đăng nhập: {checkCmd} báo chưa đăng nhập, và ô terminal đã thoát.</Banner>
              <div className="text-bt-sm text-bt-mute">
                {check?.listed ? "Tài khoản vẫn trong danh sách nhưng phiên mới sẽ bỏ qua nó." : "Tài khoản chưa vào danh sách nên không phiên nào dùng nó."} Thư mục được giữ để chạy lại. “Để sau” sẽ hiện dòng “Đăng nhập dở” trong Cài đặt.
              </div>
            </div>
          )}
        </aside>
      </div>
    </Modal>
  );
}

function DeleteDialog({ t, onClose }: { t: Target; onClose: () => void }) {
  const { quotas, refresh, setStandby } = useLive();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<AccountBusy | null>(null);
  const [working, setWorking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setBusy(await accountBusy(t.agent, t.id));
    } catch {
      setBusy({ sessions: [], jobs: [] });
    }
  }, [t.agent, t.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const n = (busy?.sessions.length ?? 0) + (busy?.jobs.length ?? 0);
  const listed = quotas.some((q) => q.agent === t.agent && (q.accountId ?? "default") === t.id);
  const next = autoPick(
    quotas.filter((q) => !(q.agent === t.agent && (q.accountId ?? "default") === t.id)),
    t.agent,
  ).use;
  const remove = async () => {
    setWorking(true);
    setErr(null);
    try {
      await deleteAccount(t.agent, t.id, t.home ?? undefined);
      await refresh();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.body.code === "busy") await load();
      setErr(msg(e, "Không thoát được"));
      setWorking(false);
    }
  };
  return (
    <Modal
      agent={t.agent}
      title={listed ? `Thoát ${agents[t.agent].name} - ${t.label}?` : `Huỷ đăng nhập dở ${agents[t.agent].name} - ${t.label}?`}
      width="md:max-w-[520px]"
      onClose={onClose}
      footer={
        <>
          <Btn autoFocus onClick={onClose}>
            Giữ lại
          </Btn>
          <button type="button" disabled={working || busy === null || n > 0} onClick={() => void remove()} className={`${danger} disabled:cursor-not-allowed disabled:opacity-40`}>
            {working ? "Đang xoá…" : "Xoá thư mục và thoát"}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        {n > 0 && busy && (
          <div className="rounded-lg border border-bt-warn/50 bg-bt-warn/10 p-3">
            <div className="mb-2 font-semibold text-bt-warn">Chưa thoát được: {n} phiên đang chạy trên tài khoản này</div>
            {busy.sessions.map((s) => (
              <div key={s.id} className="flex items-center gap-2 text-bt-sm">
                <span className="bt-dot-running size-2 rounded-full" />
                <span>{s.cwd.split("/").filter(Boolean).pop()}</span>
                <span className="min-w-0 truncate text-bt-mute">{s.title}</span>
                <Btn className="ml-auto" onClick={() => navigate(`/session/${encodeURIComponent(s.id)}`)}>
                  Mở phiên
                </Btn>
              </div>
            ))}
            {busy.jobs.map((j) => (
              <div key={j.id} className="flex items-center gap-2 text-bt-sm">
                <span className="bt-dot-running size-2 rounded-full" />
                <span>{j.cwd.split("/").filter(Boolean).pop()}</span>
                <span className="text-bt-mute">job một lượt</span>
              </div>
            ))}
            <div className="mt-2 text-bt-sm text-bt-mute">Đóng phiên rồi bấm Thoát lại. Muốn ngừng nhận phiên mới ngay thì bật Standby.</div>
          </div>
        )}
        <div>
          <div className="mb-1 text-bt-md text-bt-ink2">
            Baton sẽ <b>xoá hẳn thư mục đăng nhập</b>:
          </div>
          <code className="block break-all rounded-md border border-bt-err/50 bg-bt-term px-3 py-2 font-mono text-bt-sm text-bt-ink2">{t.home}</code>
        </div>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-bt-md">
          <li>Mất đăng nhập của tài khoản này trên máy.</li>
          <li>Mất lịch sử hội thoại và số token của các phiên đã chạy bằng nó.</li>
          <li>Mất cài đặt riêng trong thư mục ({t.agent === "codex" ? "AGENTS.md, cấu hình" : t.agent === "claude" ? "CLAUDE.md, skills, MCP" : "cài đặt, hội thoại"} nếu có).</li>
          <li>Bỏ khỏi danh sách, kèm ngưỡng và Standby đã đặt.</li>
        </ul>
        <Banner tone="err">Không hoàn tác được. Muốn dùng lại phải thêm và đăng nhập từ đầu.</Banner>
        <div className="text-bt-sm text-bt-mute">Không đụng tới tài khoản khác.{next ? ` Phiên mới sẽ dùng “${fullName(next)}”.` : ""}</div>
        {err && <Banner tone="err">{err}</Banner>}
        {listed && n === 0 && (
          <button
            type="button"
            onClick={() => {
              void setStandby(t.agent, true, t.id === "default" ? null : t.id);
              onClose();
            }}
            className="self-start text-bt-sm text-bt-run underline"
          >
            Chỉ muốn tạm nghỉ? Bật Standby, không xoá gì.
          </button>
        )}
      </div>
    </Modal>
  );
}
