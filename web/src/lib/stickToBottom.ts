// Chỉ tự cuộn theo tin mới khi người đọc đang ở cuối khung chat.
export const atBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight < 48;

// Mở một khối (diff, kết quả công cụ) làm khung dài ra mà không phát sự kiện cuộn,
// nên phải đo lại sau khi khối đã mở.
export const afterExpand = (e: { target: EventTarget }, measure: () => void): void => {
  if ((e.target as Element).closest("summary, button[aria-expanded]")) requestAnimationFrame(measure);
};
