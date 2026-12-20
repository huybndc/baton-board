type MailboxAction =
  | { label: string; action: "quick" | "close" | "closeOthers"; disabled?: boolean }
  | { label: string; action: "detail"; returnTab: string | null; disabled?: boolean };

export function mailboxMenu(source: "list" | "tab", target: string, open: string[], reading: string | null): MailboxAction[] {
  if (source === "list") return [
    { label: open.includes(target) ? "Chuyển đến tab" : "Mở tab xem nhanh", action: "quick" },
    { label: "Mở chi tiết", action: "detail", returnTab: reading },
  ];
  return [
    { label: "Mở chi tiết", action: "detail", returnTab: target },
    { label: "Đóng tab", action: "close" },
    { label: "Đóng các tab con khác", action: "closeOthers", disabled: open.length < 2 },
  ];
}
