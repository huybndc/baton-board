/** Pure parts of the right-click menu on a session (sidebar row or grid card). */

export type SessionMenuAction = "open" | "pin" | "archive" | "close";

export interface SessionMenuItem {
  action: SessionMenuAction;
  label: string;
  /** Shortcut shown on the right. */
  hint?: string;
  /** Longer explanation for the tooltip. */
  title?: string;
  danger?: boolean;
}

/** Single-letter shortcuts, in the menu and on a focused session: A = archive, D = close. */
export const SESSION_KEYS: Record<string, SessionMenuAction> = { a: "archive", d: "close" };

/** Maps a keydown to a session action; ignores modifier combos (Ctrl+A, Cmd+D…). */
export function sessionActionForKey(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): SessionMenuAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  return SESSION_KEYS[e.key.toLowerCase()] ?? null;
}

/** Items shown for one session. `closeArmed` turns "Đóng phiên" into its confirm step. */
export function sessionMenuItems(opts: { pinRank: number | null; closeArmed: boolean }): SessionMenuItem[] {
  return [
    { action: "open", label: "Mở phiên", hint: "Enter" },
    { action: "pin", label: opts.pinRank !== null ? `Bỏ ghim #${opts.pinRank}` : "Ghim lên đầu" },
    { action: "archive", label: "Lưu trữ", hint: "A", title: "Ẩn khỏi danh sách, agent vẫn chạy trong tmux" },
    opts.closeArmed
      ? { action: "close", label: "Bấm D lần nữa để đóng", hint: "D", title: "Dừng agent và đóng tmux", danger: true }
      : { action: "close", label: "Đóng phiên…", hint: "D", title: "Dừng agent và đóng tmux", danger: true },
  ];
}

/** Keeps the menu inside the viewport with an 8px margin. */
export function clampMenuPosition(
  x: number,
  y: number,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  const left = Math.max(margin, Math.min(x, viewport.width - menu.width - margin));
  const top = Math.max(margin, Math.min(y, viewport.height - menu.height - margin));
  return { left, top };
}
