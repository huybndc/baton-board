import { useCallback, useEffect, useState, type ReactNode } from "react";
import { fetchStatus, LOGIN_REQUIRED, needsLogin, type AuthStatus } from "../lib/remoteAuth";
import { RemoteLogin } from "./RemoteLogin";

let patched = false;

/** Báo về cổng khi một request /api bị core trả 401 "login required" (cookie hết hạn hoặc bị đăng xuất). */
function watchFetch(): void {
  if (patched || typeof window === "undefined") return;
  patched = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await orig(input, init);
    if (res.status === 401) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = (await res.clone().json().catch(() => ({}))) as { error?: unknown };
      if (needsLogin(url, res.status, body.error)) window.dispatchEvent(new Event(LOGIN_REQUIRED));
    }
    return res;
  };
}

/** Mở từ xa mà chưa vào: chỉ vẽ màn đăng nhập, không chạy phần còn lại của app. Trên máy này đi thẳng vào. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null | undefined>(undefined);

  const check = useCallback(async () => {
    setStatus(await fetchStatus());
  }, []);

  useEffect(() => {
    watchFetch();
    void check();
    const again = () => void check();
    window.addEventListener(LOGIN_REQUIRED, again);
    return () => window.removeEventListener(LOGIN_REQUIRED, again);
  }, [check]);

  if (status === undefined) return null;
  // Lỗi mạng hoặc core cũ (status null): để app tự báo mất kết nối như trước.
  if (status && status.remote && !status.loggedIn) {
    return <RemoteLogin passwordSet={status.passwordSet} retryAfter={status.retryAfter} onDone={() => void check()} />;
  }
  return <>{children}</>;
}
