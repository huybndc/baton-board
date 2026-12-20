import type { OpenedBy } from "../lib/opener.ts";
export type AgentId = "claude" | "codex" | "copilot" | "antigravity";
export type DisplayAgentId = AgentId | "shell";
export type SessionStatus = "running" | "idle" | "review" | "quota" | "standby" | "error" | "interrupted";
export type QuotaSource = "measured" | "manual" | "none";

export interface Agent {
  id: DisplayAgentId;
  name: string;
  glyph: string;
  tone: string;
}

export const agents: Record<DisplayAgentId, Agent> = {
  claude: { id: "claude", name: "Claude", glyph: "C", tone: "#D97757" },
  codex: { id: "codex", name: "Codex", glyph: ">_", tone: "#7A9DFF" },
  copilot: { id: "copilot", name: "Copilot", glyph: "Co", tone: "#D4D4D4" },
  antigravity: { id: "antigravity", name: "Antigravity", glyph: "A", tone: "#4DAAFC" },
  shell: { id: "shell", name: "Shell", glyph: "$", tone: "#9D9D9D" },
};

export function normalizeAgentId(raw: string | null | undefined): DisplayAgentId {
  if (raw === "claude" || raw === "codex" || raw === "copilot" || raw === "antigravity" || raw === "shell") return raw;
  return "shell";
}

export interface Session {
  /** Live terminal transport for this dialog. The board keeps the dialog uid. */
  terminalId?: string;
  kind?: "terminal" | "dialog";
  model?: string | null;
  mode?: string;
  uid: string;
  openedBy?: OpenedBy | null;
  handedOffTo?: string;
  originalOpenedBy?: OpenedBy | null;
  role?: "head";
  level?: number | null;
  agent: DisplayAgentId;
  /** the account it runs on; null for the agent's own login */
  accountId?: string | null;
  /** that account's short label ("Mặc định", "Acc B"), filled from /api/baton/status */
  accountLabel?: string | null;
  dir: string;
  rawCwd?: string | null;
  status: SessionStatus;
  /** C5 display warning only. The turn is still working. */
  stalled?: boolean;
  /** commands still running after the turn ended; such a session counts as running */
  background?: number;
  since: string;
  summary: string;
  lines: string[];
  lastMessage?: { at: number; text: string };
  screen?: string;
  ansiScreen?: string;
  step?: [number, number];
  createdAt_ms?: number | null;
  activityAt_ms?: number | null;
  pinIndex?: number | null;
  interactiveMenu?: boolean;
  quotaResetsAt_sec?: number | null;
  archived?: boolean;
  /** The terminal exited but core still retains the session record. */
  ended?: boolean;
  archivedAt_ms?: number | null;
}

export const CLAUDE_REVIEW_ANSI = [
  "\x1b[35m●\x1b[0m \x1b[1mUpdate\x1b[0m(\x1b[36mserver/agents/rate-limit/rate-limit-routes.ts\x1b[0m)",
  "\x1b[48;2;75;28;31m\x1b[38;2;255;123;114m-   app.post(\"/api/rate-limits/refresh\", ...)                      \x1b[0m",
  "\x1b[48;2;25;61;43m\x1b[38;2;141;219;140m+   refreshRateLimits(deps, now); // tự đo sau mỗi lượt Claude    \x1b[0m",
  "",
  "\x1b[33m?\x1b[0m \x1b[1mChạy lệnh kiểm thử:\x1b[0m \x1b[93mnpx vitest run rate-limit-routes.spec.ts\x1b[0m",
  "❯ 1. Yes, allow once",
  "  2. Allow for this session",
  "  3. No, cancel",
].join("\n");

const ANTIGRAVITY_RUN_ANSI = [
  "\x1b[34m●\x1b[0m \x1b[1mInspect\x1b[0m \x1b[36msrc/lib/ansi.ts\x1b[0m",
  "\x1b[90m  ⎿  ANSI 16/256/24-bit sẵn sàng\x1b[0m",
  "\x1b[34m●\x1b[0m \x1b[1mBash\x1b[0m(\x1b[93mnpm run build\x1b[0m)",
  "\x1b[32m  ✓ 42 modules transformed\x1b[0m \x1b[90m- 145 ms\x1b[0m",
  "\x1b[34m⠋\x1b[0m \x1b[36mĐang kiểm tra chuột cuộn lịch sử và bôi đen copy…\x1b[0m",
].join("\n");

const CODEX_ERR_ANSI = [
  "\x1b[34m•\x1b[0m Ran \x1b[93mnpm test -- studio-store\x1b[0m",
  "\x1b[32m  ✓\x1b[0m saves shots by app/name/state \x1b[90m(14 ms)\x1b[0m",
  "\x1b[1;91m  ✗ deletes screen when file is gone (31 ms)\x1b[0m",
  "\x1b[48;2;75;28;31m\x1b[38;2;255;123;114m    ENOENT: no such file '.studio/Baton/Phien/ipad.png'           \x1b[0m",
  "\x1b[1;91m  Process exited with code 1\x1b[0m",
].join("\n");

const COPILOT_DONE_ANSI = [
  "\x1b[90m> Gộp hai migration 0031 và 0032 thành một\x1b[0m",
  "\x1b[32m✓\x1b[0m Đã gộp vào \x1b[36m0031_slides_order.sql\x1b[0m, xóa \x1b[48;2;75;28;31m\x1b[38;2;255;123;114m0032\x1b[0m.",
  "\x1b[32m✓\x1b[0m Chạy trên DB mới: \x1b[1mPASS\x1b[0m \x1b[90m(1.8 s)\x1b[0m",
  "\x1b[34m❯\x1b[0m \x1b[90mChờ yêu cầu tiếp theo…\x1b[0m",
].join("\n");

export const SETTINGS_PREVIEW_ANSI = [
  "\x1b[35m●\x1b[0m \x1b[1mBash\x1b[0m(\x1b[93mnpx vitest run rate-limit-routes.spec.ts\x1b[0m)",
  "\x1b[32m  ✓\x1b[0m \x1b[36mtest/server/agents/rate-limit/rate-limit-routes.spec.ts\x1b[0m \x1b[90m(3 tests) 46ms\x1b[0m",
  "\x1b[48;2;75;28;31m\x1b[38;2;255;123;114m-  claude: null (cũ 222 phút)                                     \x1b[0m",
  "\x1b[48;2;25;61;43m\x1b[38;2;141;219;140m+  claude: 5h 48% - 7d 29% (đo lúc 02:35)                         \x1b[0m",
  "\x1b[33m⚠\x1b[0m Codex đang ở \x1b[1;91m95%\x1b[0m (ngưỡng 80%) - Antigravity: nhập tay nhanh trên thanh Hạn mức",
].join("\n");

export const sessions: Session[] = [
  {
    uid: "a3f9",
    agent: "claude",
    dir: "baton_old",
    status: "review",
    since: "vừa xong",
    summary: "Chạy lệnh kiểm thử rate-limit-routes.spec.ts",
    lines: [
      "● Update(server/agents/rate-limit/rate-limit-routes.ts)",
      '-   app.post("/api/rate-limits/refresh", ...)',
      "+   refreshRateLimits(deps, now); // tự đo sau mỗi lượt Claude",
      "? Chạy lệnh kiểm thử: npx vitest run rate-limit-routes.spec.ts",
      "❯ 1. Yes, allow once",
      "  2. Allow for this session",
      "  3. No, cancel",
    ],
    screen: [
      "● Update(server/agents/rate-limit/rate-limit-routes.ts)",
      '-   app.post("/api/rate-limits/refresh", ...)',
      "+   refreshRateLimits(deps, now); // tự đo sau mỗi lượt Claude",
      "",
      "? Chạy lệnh kiểm thử: npx vitest run rate-limit-routes.spec.ts",
      "❯ 1. Yes, allow once",
      "  2. Allow for this session",
      "  3. No, cancel",
    ].join("\n"),
    ansiScreen: CLAUDE_REVIEW_ANSI,
  },
  {
    uid: "e118",
    agent: "antigravity",
    dir: "baton_old",
    status: "running",
    since: "đang chạy",
    summary: "Kiểm tra ANSI màu, cuộn lịch sử và chuột",
    lines: [
      "● Inspect src/lib/ansi.ts",
      "  ⎿  ANSI 16/256/24-bit sẵn sàng",
      "● Bash(npm run build)",
      "  ✓ 42 modules transformed - 145 ms",
      "⠋ Đang kiểm tra chuột cuộn lịch sử và bôi đen copy…",
    ],
    ansiScreen: ANTIGRAVITY_RUN_ANSI,
  },
  {
    uid: "7be2",
    agent: "codex",
    dir: "Prompting",
    status: "error",
    since: "2 phút",
    summary: "Viết test cho studio-store",
    lines: [
      "• Ran npm test -- studio-store",
      "  ✓ saves shots by app/name/state (14 ms)",
      "  ✗ deletes screen when file is gone (31 ms)",
      "    ENOENT: no such file '.studio/Baton/Phien/ipad.png'",
      "  Process exited with code 1",
    ],
    ansiScreen: CODEX_ERR_ANSI,
  },
  {
    uid: "c04d",
    agent: "copilot",
    dir: "alpha_app",
    status: "idle",
    since: "4 phút",
    summary: "Gộp migration 0031 và 0032",
    lines: [
      "> Gộp hai migration 0031 và 0032 thành một",
      "✓ Đã gộp vào 0031_slides_order.sql, xóa 0032.",
      "✓ Chạy trên DB mới: PASS (1.8 s)",
      "❯ Chờ yêu cầu tiếp theo…",
    ],
    ansiScreen: COPILOT_DONE_ANSI,
  },
];

export interface LastWindow {
  usedPercentage: number;
  resetsAt_sec: number | null;
}

/** The last measurement of a login, however old (core: `lastReading`). */
export interface LastReading {
  reportedAt_ms: number;
  fiveHour: LastWindow | null;
  sevenDay: LastWindow | null;
}

export interface Quota {
  resetAt?: string | null;
  resetSource?: import("../lib/weeklyReset").ResetSource | null;
  key: string;
  agent: AgentId;
  accountId: string | null;
  accountLabel: string | null;
  five: number | null;
  week: number | null;
  threshold: number;
  standby: boolean;
  source: QuotaSource;
  updatedAt: string | null;
  expires: string | null;
  /** from /api/baton/status (core with accounts); absent on demo data and older servers */
  account?: QuotaAccount;
  /** absent on demo data and older servers */
  last?: LastReading | null;
}

export interface QuotaAccount {
  home: string | null;
  quotaLimited: boolean;
  loginState: "ok" | "expired" | "unknown";
  identity: { email?: string; plan?: string } | null;
  canLogout?: boolean;
  activeSessions: number;
  loginPane: string | null;
  manualPercent: number | null;
  fiveResetsAt_sec: number | null;
  weekResetsAt_sec: number | null;
  /** why new sessions pass this login over; null when it may take work */
  block: {
    code: string | null;
    reason: string;
    window?: "fiveHour" | "sevenDay" | null;
    percent?: number;
    threshold?: number;
    resetsAt_sec?: number | null;
  } | null;
}

export const quotas: Quota[] = [
  { key: "claude", agent: "claude", accountId: null, accountLabel: null, five: 48, week: 29, threshold: 90, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "antigravity", agent: "antigravity", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: false, source: "none", updatedAt: null, expires: null },
  { key: "codex", agent: "codex", accountId: null, accountLabel: null, five: 21, week: 95, threshold: 80, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "copilot", agent: "copilot", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: true, source: "none", updatedAt: null, expires: "2026-12-20" },
];

export const multiAccountQuotas: Quota[] = [
  { key: "claude", agent: "claude", accountId: null, accountLabel: null, five: 42, week: 18, threshold: 90, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "claude:work", agent: "claude", accountId: "work", accountLabel: "Work", five: 12, week: 6, threshold: 90, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "antigravity", agent: "antigravity", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: false, source: "none", updatedAt: null, expires: null },
  { key: "codex", agent: "codex", accountId: null, accountLabel: null, five: 21, week: 95, threshold: 80, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "codex:acc2", agent: "codex", accountId: "acc2", accountLabel: "Hạn chế quota 2", five: 34, week: 40, threshold: 80, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "copilot", agent: "copilot", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: true, source: "none", updatedAt: null, expires: "2026-12-20" },
];

export const overviewSessions: Session[] = [
  {
    uid: "ov-1",
    agent: "claude",
    dir: "baton_old/app",
    status: "review",
    since: "2 phút",
    summary: "Chạy build lại backend sau khi sửa auth-gate",
    step: [3, 4],
    lines: [
      "? Cho phép chạy lệnh ngoài sandbox:",
      "$ rm -rf dist && npx vite build",
      "❯ 1. Yes, allow once",
      "  2. No, cancel",
    ],
    ansiScreen: CLAUDE_REVIEW_ANSI,
  },
  {
    uid: "ov-2",
    agent: "codex",
    dir: "Prompting",
    status: "error",
    since: "4 phút",
    summary: "Chạy bộ test studio-store.spec.ts",
    step: [2, 5],
    lines: [
      "FAIL server/studio-store.spec.ts",
      "  Error: ENOENT: no such file '.studio/Baton/ipad.png'",
      "  Process exited with code 1",
    ],
    ansiScreen: CODEX_ERR_ANSI,
  },
  {
    uid: "ov-3",
    agent: "antigravity",
    dir: "baton_old/web",
    status: "running",
    since: "đang chạy",
    summary: "Nối web/ với /api/tmux/sessions và /api/rate-limits",
    step: [4, 5],
    lines: [
      "● Edited src/lib/liveStore.tsx (+84 -12)",
      "● Ran npm run build → dist/assets/index.js (169 ms)",
      "● Đang kiểm tra trên trình duyệt headless…",
    ],
    ansiScreen: ANTIGRAVITY_RUN_ANSI,
  },
  {
    uid: "ov-4",
    agent: "copilot",
    dir: "alpha_app",
    status: "running",
    since: "đang chạy",
    summary: "Gộp migration 0031 và 0032 cho slide_order",
    step: [2, 3],
    lines: [
      "● Đã gộp vào 0031_slides_order.sql",
      "● Đang chạy sqlite3 migrate trên DB mẫu…",
    ],
  },
  {
    uid: "ov-5",
    agent: "claude",
    dir: "baton_old/app",
    status: "running",
    since: "đang chạy",
    summary: "Viết test cho POST /api/sessions và phím Enter",
    step: [1, 4],
    lines: [
      "● Read(server/routes/terminalReply.ts)",
      "● Đang viết spec test gửi Enter và Esc…",
    ],
  },
  {
    uid: "ov-6",
    agent: "antigravity",
    dir: "Prompting",
    status: "idle",
    since: "14 phút",
    summary: "Chụp ảnh mockup 3 thiết bị cho Xưởng UI",
    step: [6, 6],
    lines: [
      "✓ Đã lưu 5 ảnh vào UI Lab/Xưởng UI lắp ráp (26-11)",
      "> Chờ yêu cầu tiếp theo",
    ],
    ansiScreen: COPILOT_DONE_ANSI,
  },
  {
    uid: "ov-7",
    agent: "codex",
    dir: "PC-Monitor",
    status: "standby",
    since: "28 phút",
    summary: "Tối ưu vòng lặp đọc nhiệt độ GPU",
    step: [2, 4],
    lines: [
      "• Đã sửa SensorReader.cs (+18 -9)",
      "• Tạm dừng gửi prompt mới (Standby)",
    ],
  },
];

export const overviewQuotas: Quota[] = [
  { key: "claude", agent: "claude", accountId: null, accountLabel: null, five: 42, week: 8, threshold: 90, standby: false, source: "measured", updatedAt: "mẫu", expires: null },
  { key: "antigravity", agent: "antigravity", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: false, source: "none", updatedAt: null, expires: null },
  { key: "codex", agent: "codex", accountId: null, accountLabel: null, five: null, week: null, threshold: 80, standby: false, source: "none", updatedAt: null, expires: null },
  { key: "copilot", agent: "copilot", accountId: null, accountLabel: null, five: null, week: null, threshold: 90, standby: false, source: "none", updatedAt: null, expires: "2026-12-20" },
];

export const reviewCommand = "rm -rf dist node_modules/.vite && npx vite build";

