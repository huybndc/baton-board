import type { DisplayAgentId } from "../fixtures/data";

export type SlashCommandKind = "picker" | "action" | "info";

export interface SlashCommandItem {
  cmd: string;
  desc: string;
  kind: SlashCommandKind;
  /** Optional hint shown after the command (e.g. "[ghi chú]"). */
  argsHint?: string;
}

const COMMON_TAIL: SlashCommandItem[] = [
  { cmd: "/clear", desc: "Xoá ngữ cảnh phiên hiện tại để bắt đầu việc mới", kind: "action" },
  { cmd: "/help", desc: "Xem danh sách đầy đủ lệnh của CLI", kind: "info" },
];

const BY_AGENT: Record<DisplayAgentId, SlashCommandItem[]> = {
  claude: [
    { cmd: "/model", desc: "Đổi model đang chạy — mở bảng chọn trực tiếp của CLI", kind: "picker" },
    { cmd: "/compact", desc: "Nén ngữ cảnh hội thoại để tiết kiệm token và quota", kind: "action", argsHint: "[chủ đề]" },
    { cmd: "/effort", desc: "Đổi mức suy luận (low / medium / high)", kind: "picker" },
    { cmd: "/clear", desc: "Xoá ngữ cảnh phiên hiện tại để bắt đầu việc mới", kind: "action" },
    { cmd: "/cost", desc: "Xem lượng token và chi phí đã dùng trong phiên", kind: "info" },
    { cmd: "/context", desc: "Xem chi tiết dung lượng ngữ cảnh hiện tại", kind: "info" },
    { cmd: "/status", desc: "Kiểm tra phiên bản, tài khoản và trạng thái CLI", kind: "info" },
    { cmd: "/resume", desc: "Mở lại một phiên hội thoại trước đó", kind: "picker" },
    { cmd: "/help", desc: "Xem tất cả lệnh hỗ trợ của Claude Code", kind: "info" },
  ],
  antigravity: [
    { cmd: "/model", desc: "Đổi model Gemini / Claude — mở bảng chọn trực tiếp", kind: "picker" },
    { cmd: "/compact", desc: "Nén lịch sử hội thoại để giải phóng ngữ cảnh", kind: "action" },
    { cmd: "/clear", desc: "Xoá ngữ cảnh hiện tại trong phiên", kind: "action" },
    { cmd: "/plan", desc: "Bật chế độ lập kế hoạch từng bước trước khi làm", kind: "action" },
    { cmd: "/status", desc: "Xem trạng thái phiên Antigravity CLI", kind: "info" },
    { cmd: "/help", desc: "Xem danh sách lệnh của Antigravity", kind: "info" },
  ],
  codex: [
    { cmd: "/model", desc: "Đổi model Codex và mức suy luận", kind: "picker" },
    { cmd: "/compact", desc: "Nén ngữ cảnh hội thoại hiện tại", kind: "action" },
    { cmd: "/status", desc: "Xem trạng thái và hạn mức phiên Codex", kind: "info" },
    { cmd: "/new", desc: "Bắt đầu hội thoại mới sạch ngữ cảnh", kind: "action" },
    { cmd: "/diff", desc: "Xem nhanh thay đổi git hiện tại", kind: "info" },
    ...COMMON_TAIL,
  ],
  copilot: [
    { cmd: "/model", desc: "Đổi model GitHub Copilot CLI", kind: "picker" },
    { cmd: "/compact", desc: "Tóm tắt ngữ cảnh phiên", kind: "action" },
    { cmd: "/usage", desc: "Xem thống kê lượt dùng hiện tại", kind: "info" },
    ...COMMON_TAIL,
  ],
  shell: COMMON_TAIL,
};

export const SLASH_KIND_LABEL: Record<SlashCommandKind, string> = {
  picker: "Hộp chọn",
  action: "Chạy ngay",
  info: "Thông tin",
};

export function slashCommandsFor(agent: DisplayAgentId): SlashCommandItem[] {
  return BY_AGENT[agent] ?? COMMON_TAIL;
}

/** True while the composer holds a single-token slash prefix like "/" or "/mod". */
export function shouldOpenSlashPalette(input: string): boolean {
  if (!input.startsWith("/")) return false;
  if (input.includes("\n")) return false;
  // Once the user types a space after the command (e.g. "/compact focus auth"), hide the picker.
  return !/\s/.test(input);
}

export function filterSlashCommands(agent: DisplayAgentId, input: string): SlashCommandItem[] {
  const list = slashCommandsFor(agent);
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed === "/") return list;
  const query = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
  if (!query) return list;
  const starts: SlashCommandItem[] = [];
  const contains: SlashCommandItem[] = [];
  for (const item of list) {
    const name = item.cmd.slice(1).toLowerCase();
    if (name.startsWith(query)) starts.push(item);
    else if (name.includes(query) || item.desc.toLowerCase().includes(query)) contains.push(item);
  }
  return [...starts, ...contains];
}

export function isPickerSlashCommand(agent: DisplayAgentId, text: string): boolean {
  const token = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!token.startsWith("/")) return false;
  return slashCommandsFor(agent).some((item) => item.cmd === token && item.kind === "picker");
}
