// Đăng nhập khi mở Baton từ thiết bị khác (core: src/auth.ts). Trên máy này core không hỏi.
export const LOGIN_REQUIRED = "baton:login-required";

export interface AuthStatus {
  remote: boolean;
  passwordSet: boolean;
  loggedIn: boolean;
  retryAfter?: number;
  changedAt?: string | null;
  devices?: { count: number; last: { device: string; lastUsedAt: string } | null };
  failures7d?: number;
}

export type AuthResult =
  | { ok: true }
  | { ok: false; kind: "wrong" | "locked" | "notset" | "rule" | "network" | "denied"; retryAfter?: number };

export function mmss(secs: number): string {
  const s = Math.max(0, Math.ceil(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Lỗi của ô mật khẩu mới, hoặc null khi đặt được. Không đòi độ dài hay độ mạnh (Huy, 4-12). */
export function newPasswordProblem(pw: string, again: string): string | null {
  if (pw.length === 0) return "Chưa gõ mật khẩu.";
  if (pw.length > 200) return "Dài quá 200 ký tự.";
  if (pw !== again) return "Hai lần gõ chưa khớp.";
  return null;
}

/** Lời báo khi bấm lưu mà chưa lưu được; null khi gửi được. */
export function formProblem(f: { pw: string; again: string; needCurrent: boolean; current: string }): string | null {
  if (f.needCurrent && f.current.length === 0) return "Chưa gõ mật khẩu hiện tại.";
  if (f.pw.length > 0 && f.again.length === 0) return "Gõ lại mật khẩu mới vào ô Nhập lại.";
  return newPasswordProblem(f.pw, f.again);
}

/** Chỉ 401 của cổng đăng nhập (không phải 401 của /api/auth/* hay của dịch vụ khác) mới đưa về màn đăng nhập. */
export function needsLogin(url: string, status: number, error: unknown): boolean {
  return status === 401 && error === "login required" && url.includes("/api/") && !url.includes("/api/auth/");
}

export async function fetchStatus(): Promise<AuthStatus | null> {
  try {
    const r = await fetch("/api/auth/status", { credentials: "same-origin" });
    return r.ok ? ((await r.json()) as AuthStatus) : null;
  } catch {
    return null;
  }
}

async function post(path: string, body?: unknown): Promise<AuthResult> {
  let r: Response;
  try {
    r = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, kind: "network" };
  }
  if (r.ok) return { ok: true };
  const j = (await r.json().catch(() => ({}))) as { retryAfter?: number };
  if (r.status === 401) return { ok: false, kind: "wrong" };
  if (r.status === 429) return { ok: false, kind: "locked", retryAfter: j.retryAfter ?? Number(r.headers.get("retry-after") ?? 60) };
  if (r.status === 409) return { ok: false, kind: "notset" };
  if (r.status === 400) return { ok: false, kind: "rule" };
  if (r.status === 403) return { ok: false, kind: "denied" };
  return { ok: false, kind: "network" };
}

/** `remember: false` = cookie phiên, đóng trình duyệt (hoặc sau 12 giờ) là phải nhập lại. */
export const login = (password: string, remember = true) => post("/api/auth/login", { password, remember });
export const logout = () => post("/api/auth/logout");
export const revokeAll = () => post("/api/auth/revoke-all");
/** Tại máy: chỉ cần mật khẩu mới. Từ xa: phải kèm mật khẩu hiện tại. */
export const changePassword = (password: string, current?: string) =>
  post("/api/auth/password", current === undefined ? { password } : { current, password });
