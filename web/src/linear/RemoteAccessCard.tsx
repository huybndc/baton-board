import { useEffect, useState, type FormEvent } from "react";
import { changePassword, fetchStatus, formProblem, logout, mmss, revokeAll, type AuthResult, type AuthStatus } from "../lib/remoteAuth";

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
    : `${d.getDate()}/${d.getMonth() + 1}`;
};

function failText(r: AuthResult): string {
  if (r.ok) return "";
  if (r.kind === "wrong") return "Mật khẩu hiện tại chưa đúng.";
  if (r.kind === "locked") return `Sai nhiều lần nên tạm khoá. Thử lại sau ${mmss(r.retryAfter ?? 60)}.`;
  if (r.kind === "rule") return "Chưa lưu được mật khẩu này (trống hoặc dài quá 200 ký tự).";
  if (r.kind === "denied") return "Phiên đăng nhập đã hết. Tải lại trang rồi vào lại.";
  return "Không nối được Baton. Thử lại sau.";
}

/** Mật khẩu mới + nhập lại (+ mật khẩu hiện tại khi đổi từ xa). */
function PasswordForm({ needCurrent, submitLabel, onDone, onCancel }: { needCurrent: boolean; submitLabel: string; onDone: () => void; onCancel?: () => void }) {
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const problem = formProblem({ pw, again, needCurrent, current });
  const ready = !problem;
  const mismatch = again.length > 0 && again !== pw;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    const r = await changePassword(pw, needCurrent ? current : undefined);
    setBusy(false);
    if (r.ok) onDone();
    else setError(failText(r));
  }

  const type = show ? "text" : "password";
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      {needCurrent && (
        <label className="flex max-w-[312px] flex-col gap-1.5 text-xs font-semibold text-[var(--k-ink)]">
          Mật khẩu hiện tại
          <input className="ln-input h-9 text-[13px]" type={type} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </label>
      )}
      <div className="grid max-w-[640px] gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--k-ink)]">
          Mật khẩu mới
          <input className="ln-input h-9 text-[13px]" type={type} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--k-ink)]">
          Nhập lại
          <input className="ln-input h-9 text-[13px]" type={type} value={again} onChange={(e) => { setAgain(e.target.value); setError(""); }} placeholder="Gõ lại đúng mật khẩu mới" autoComplete="new-password" required aria-invalid={mismatch} />
        </label>
      </div>
      {mismatch && !error && <p className="m-0 text-xs text-[var(--k-bad-ink-3)]">Chưa khớp với mật khẩu mới.</p>}
      <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--k-mute)]">
        <button type="button" className="ln-btn ghost sm" onClick={() => setShow((s) => !s)} aria-pressed={show}>
          {show ? "Ẩn" : "Hiện"}
        </button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-xs text-[var(--k-bad-ink-3)]">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button type="submit" className="ln-btn primary" disabled={busy} aria-disabled={!ready}>
          {busy ? "Đang lưu…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="ln-btn ghost" onClick={onCancel}>
            Huỷ
          </button>
        )}
      </div>
    </form>
  );
}

function Row({ k, children, action }: { k: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[180px_1fr_auto]">
      <span className="font-semibold text-[var(--k-ink)]">{k}</span>
      <span className="text-[var(--k-ink)]">{children}</span>
      {action ?? <span />}
    </div>
  );
}

export function RemoteAccessCard() {
  const [st, setSt] = useState<AuthStatus | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState("");

  const load = async () => setSt(await fetchStatus());
  useEffect(() => {
    void load();
  }, []);

  const done = (msg: string) => {
    setEditing(false);
    setConfirm(false);
    setNote(msg);
    void load();
  };

  let body: React.ReactNode;
  if (st === undefined) body = <p className="m-0 text-xs text-[var(--k-mute)]">Đang tải…</p>;
  else if (st === null) body = <p className="m-0 text-xs text-[var(--k-bad-ink-3)]">Không đọc được trạng thái đăng nhập từ máy chủ Baton.</p>;
  else if (!st.remote && !st.passwordSet)
    body = (
      <>
        <div role="status" className="flex flex-col gap-1 rounded-lg border border-[rgb(var(--k-warn-rgb)/0.45)] bg-[var(--ln-warn-soft)] px-4 py-3">
          <strong className="font-semibold text-[var(--k-ink-hi)]">Chưa có mật khẩu</strong>
          <span>Mở từ xa đang bị chặn cho tới khi bạn đặt.</span>
        </div>
        <PasswordForm needCurrent={false} submitLabel="Đặt mật khẩu" onDone={() => done("Đã đặt. Giờ mở Baton từ thiết bị khác sẽ hỏi mật khẩu này.")} />
      </>
    );
  else if (!st.remote)
    body = (
      <>
        <div className="flex flex-col divide-y divide-[var(--k-line)] rounded-lg border border-[var(--k-line)]">
          <Row
            k="Mật khẩu"
            action={
              !editing && (
                <button type="button" className="ln-btn sm" onClick={() => setEditing(true)}>
                  Đổi mật khẩu
                </button>
              )
            }
          >
            Đã đặt {st.changedAt && <small className="ml-1.5 text-xs text-[var(--k-mute)]">đổi lần cuối {when(st.changedAt)}</small>}
          </Row>
          {editing && (
            <div className="px-4 py-3">
              <PasswordForm needCurrent={false} submitLabel="Lưu mật khẩu mới" onCancel={() => setEditing(false)} onDone={() => done("Đã đổi mật khẩu. Mọi thiết bị phải đăng nhập lại.")} />
            </div>
          )}
          <div>
            <Row
              k="Thiết bị đang vào"
              action={
                !confirm && (
                  <button type="button" className="ln-btn sm danger" disabled={!st.devices?.count} onClick={() => setConfirm(true)}>
                    Đăng xuất tất cả
                  </button>
                )
              }
            >
              {st.devices?.count ? `${st.devices.count} thiết bị` : "Chưa có"}{" "}
              {st.devices?.last && (
                <small className="text-xs text-[var(--k-mute)]">
                  gần nhất {st.devices.last.device}, {when(st.devices.last.lastUsedAt)}
                </small>
              )}
            </Row>
            {confirm && (
              <div role="alertdialog" aria-label="Xác nhận đăng xuất" className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md bg-[var(--ln-bad-soft)] p-3">
                <span>Đăng xuất cả {st.devices?.count} thiết bị? Lần sau mở từ xa phải nhập lại mật khẩu.</span>
                <span className="flex gap-2">
                  <button type="button" className="ln-btn sm" onClick={() => setConfirm(false)} autoFocus>
                    Huỷ
                  </button>
                  <button type="button" className="ln-btn sm danger-solid" onClick={async () => { await revokeAll(); done("Đã đăng xuất mọi thiết bị."); }}>
                    Đăng xuất
                  </button>
                </span>
              </div>
            )}
          </div>
          <Row k="Đăng nhập sai">{st.failures7d ?? 0} lần trong 7 ngày</Row>
        </div>
        <p className="m-0 text-xs text-[var(--k-mute)]">Đổi mật khẩu thì mọi thiết bị cũng bị đăng xuất.</p>
      </>
    );
  else
    body = (
      <>
        <div className="flex flex-col divide-y divide-[var(--k-line)] rounded-lg border border-[var(--k-line)]">
          <Row
            k="Mật khẩu"
            action={
              !editing && (
                <button type="button" className="ln-btn sm" onClick={() => setEditing(true)}>
                  Đổi mật khẩu
                </button>
              )
            }
          >
            Đã đặt
          </Row>
          {editing && (
            <div className="px-4 py-3">
              <PasswordForm needCurrent submitLabel="Lưu mật khẩu mới" onCancel={() => setEditing(false)} onDone={() => done("Đã đổi mật khẩu. Thiết bị này vẫn vào, các thiết bị khác phải đăng nhập lại.")} />
            </div>
          )}
          <Row
            k="Thiết bị này"
            action={
              <button type="button" className="ln-btn sm" onClick={async () => { await logout(); location.reload(); }}>
                Đăng xuất
              </button>
            }
          >
            Đang vào từ xa
          </Row>
        </div>
        <p className="m-0 text-xs text-[var(--k-mute)]">Đổi mật khẩu thì các thiết bị khác bị đăng xuất. Xem thiết bị và số lần sai ở máy Windows.</p>
      </>
    );

  return (
    <div className="ln-card flex flex-col gap-3.5 p-4 text-[13px] md:p-5" data-testid="remote-access">
      <div>
        <h2 className="m-0 text-[15px] font-bold text-[var(--k-ink-hi)]">Truy cập từ xa</h2>
        <p className="m-0 mt-0.5 max-w-[72ch] text-xs text-[var(--k-mute)]">
          Chỉ hỏi mật khẩu khi mở Baton từ thiết bị khác qua Tailscale. Trên máy này và với agent thì không hỏi.
        </p>
      </div>
      {note && (
        <p role="status" className="m-0 text-xs text-[var(--k-good-ink)]">
          {note}
        </p>
      )}
      {body}
    </div>
  );
}
