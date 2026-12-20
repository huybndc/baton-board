import { useEffect, useRef, useState, type FormEvent } from "react";
import { Logo } from "../components/ui";
import { parsePref, THEME_KEY } from "../lib/theme";
import { login, mmss } from "../lib/remoteAuth";
import "./login.css";

/** Nền sáng trừ khi trình duyệt này đã chọn tay nền tối (Huy chốt 4-12). */
function tone(): "light" | "dark" {
  try {
    return parsePref(localStorage.getItem(THEME_KEY)) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function RemoteLogin({ passwordSet, retryAfter, onDone }: { passwordSet: boolean; retryAfter?: number; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"" | "wrong" | "network">("");
  const [shake, setShake] = useState(0);
  const [notset, setNotset] = useState(!passwordSet);
  const [until, setUntil] = useState(() => (retryAfter ? Date.now() + retryAfter * 1000 : 0));
  const [now, setNow] = useState(Date.now());
  const [forgot, setForgot] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const left = Math.max(0, (until - now) / 1000);
  const locked = left > 0;

  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= until) {
        setUntil(0);
        setTimeout(() => input.current?.focus());
      }
    }, 500);
    return () => clearInterval(t);
  }, [until]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pw || busy || locked) return;
    setBusy(true);
    setError("");
    const r = await login(pw, remember);
    setBusy(false);
    if (r.ok) return onDone();
    if (r.kind === "locked") {
      setPw("");
      setNow(Date.now());
      setUntil(Date.now() + (r.retryAfter ?? 60) * 1000);
    } else if (r.kind === "notset") setNotset(true);
    else {
      setError(r.kind === "wrong" ? "wrong" : "network");
      setShake((n) => n + 1);
      setTimeout(() => input.current?.select());
    }
  }

  return (
    <main className="bl" data-tone={tone()} data-testid="remote-login">
      <section className="bl-card" aria-label="Đăng nhập Baton">
        <div className="bl-brand">
          <Logo size={56} />
          <div>
            <h1 className="bl-title">Baton</h1>
            <p className="bl-sub">Bạn mở từ thiết bị khác nên cần mật khẩu.</p>
          </div>
        </div>
        {notset ? (
          <div className="bl-notset" role="status">
            <strong>Chưa mở được từ xa</strong>
            <span>Baton chưa có mật khẩu. Đặt ở máy Windows: Cài đặt › Truy cập từ xa, rồi tải lại trang này.</span>
          </div>
        ) : (
          <form key={shake} className={`bl-form ${error ? "bl-err" : ""} ${shake ? "bl-shake" : ""}`} onSubmit={submit} noValidate>
            <div className="bl-field">
              <label htmlFor="bl-pw">Mật khẩu</label>
              <div className="bl-in">
                <input
                  ref={input}
                  id="bl-pw"
                  name="password"
                  type={show ? "text" : "password"}
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                  placeholder={locked ? "Chờ hết giờ để thử lại" : "Mật khẩu bạn đã đặt"}
                  disabled={locked}
                  autoComplete="current-password"
                  autoFocus
                  aria-invalid={!!error}
                  aria-describedby="bl-msg"
                />
                <button type="button" className="bl-eye" onClick={() => setShow((s) => !s)} aria-pressed={show}>
                  {show ? "Ẩn" : "Hiện"}
                </button>
              </div>
              <div id="bl-msg" aria-live="polite">
                {locked ? (
                  <div className="bl-msg warn" role="alert">Sai 5 lần liền nên Baton tạm khoá. Thử lại sau {mmss(left)}.</div>
                ) : error === "wrong" ? (
                  <div className="bl-msg bad" role="alert">Sai mật khẩu. Kiểm tra lại rồi thử lần nữa.</div>
                ) : error === "network" ? (
                  <div className="bl-msg bad" role="alert">Không nối được Baton. Kiểm tra mạng rồi thử lại.</div>
                ) : null}
              </div>
            </div>
            <label className="bl-keep">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} aria-describedby="bl-keep-hint" />
              <span>
                <b>Ghi nhớ thiết bị này</b>
                <small id="bl-keep-hint">{remember ? "Không hỏi lại trong 30 ngày." : "Đóng trình duyệt là phải nhập lại."}</small>
              </span>
            </label>
            <button type="submit" className={`bl-primary ${busy ? "busy" : pw && !locked ? "" : "dim"}`} disabled={locked} aria-busy={busy}>
              {busy ? (
                <>
                  <span className="bl-spin" aria-hidden="true" />
                  Đang kiểm…
                </>
              ) : (
                "Vào Baton"
              )}
            </button>
          </form>
        )}
      </section>
      {!notset &&
        (forgot ? (
          <div className="bl-help" role="note">
            <b>Đặt lại trên máy Windows.</b> Mở Baton ở máy đó, vào Cài đặt › Truy cập từ xa rồi đặt mật khẩu mới. Agent vẫn chạy bình thường trong lúc này.
          </div>
        ) : (
          <button type="button" className="bl-link" onClick={() => setForgot(true)}>
            Quên mật khẩu?
          </button>
        ))}
      <p className="bl-foot">Chỉ thiết bị trong Tailscale của bạn mới mở được trang này.</p>
    </main>
  );
}
