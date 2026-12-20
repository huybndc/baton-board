export type ResetSource = "measured" | "table" | "estimated";
export function resetText(resetAt: string | null | undefined, now = Date.now()): string {
  const ms = resetAt ? Date.parse(resetAt) : NaN;
  if (!Number.isFinite(ms)) return "chưa có lịch reset";
  if (ms <= now) return "đã tới mốc reset, chờ cập nhật";
  const d = new Date(ms);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", weekday: "short" }).format(d);
  const weekday = { Sun: "chủ nhật", Mon: "thứ 2", Tue: "thứ 3", Wed: "thứ 4", Thu: "thứ 5", Fri: "thứ 6", Sat: "thứ 7" }[day];
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const hours = Math.ceil((ms - now) / 3600000);
  const left = ms - now >= 86400000 ? `${Math.floor((ms - now) / 86400000)} ngày` : `${hours} giờ`;
  return `reset ${weekday} ${time} (còn ${left})`;
}
export const resetSourceText = (source?: ResetSource | null): string => source === "measured" ? "Đo" : source === "table" ? "Bảng" : source === "estimated" ? "Ước tính, chưa có số đo" : "Chưa có nguồn";
