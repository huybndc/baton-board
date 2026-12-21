import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ExternalHeadState = "working" | "waiting" | "idle";

export interface ExternalHeadRef {
  sessionId: string;
  agent: string;
  name?: string | null;
}

export interface DesktopWindow {
  id: string;
  pid: number;
  wmClass: string;
  title: string;
  appFamily: "claude" | "antigravity";
  profileName: string | null;
}

export interface ExternalHeadInfo {
  sessionId: string;
  agent: string;
  accountLabel: string;
  profileName: string | null;
  state: ExternalHeadState;
  lastLine: string | null;
  updatedAt_ms: number | null;
  canFocus: boolean;
  windowOpen: boolean;
  windowTitle: string | null;
}

export interface ExternalHeadDeps {
  homeDir?: string;
  platform?: NodeJS.Platform;
  now?: () => number;
  listWindows?: () => DesktopWindow[];
  activateWindow?: (winId: string) => void;
  activateMacApp?: (appName: string) => void;
}

const WORKING_WINDOW_MS = 45_000;
const WAITING_WINDOW_MS = 20 * 60_000;
const TAIL_BYTES = 262_144;

export function extractUserDataProfile(cmdline: string, appFamily: "claude" | "antigravity"): string | null {
  const m = /--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(cmdline);
  const raw = m?.[1] ?? m?.[2] ?? m?.[3];
  if (!raw) return null;
  const base = path.basename(raw.replace(/[\\/]+$/, ""));
  if (!base) return null;
  const lower = base.toLowerCase();
  if (appFamily === "claude" && lower === "claude") return null;
  if (appFamily === "antigravity" && lower === "antigravity") return null;
  return base.replace(/^(?:claude|antigravity)[-_ ]*/i, "").trim() || base;
}

export function classifyDesktopProcess(
  cmdline: string,
  wmClass = "",
): { appFamily: "claude" | "antigravity"; profileName: string | null } | null {
  const lower = `${cmdline} ${wmClass}`.toLowerCase();
  if (lower.includes("claude-desktop") || lower.includes("claude.claude")) {
    return { appFamily: "claude", profileName: extractUserDataProfile(cmdline, "claude") };
  }
  if (lower.includes("antigravity")) {
    return { appFamily: "antigravity", profileName: extractUserDataProfile(cmdline, "antigravity") };
  }
  return null;
}

export function listDesktopWindows(platform: NodeJS.Platform = process.platform): DesktopWindow[] {
  if (platform !== "linux") return [];
  try {
    const out = execFileSync("wmctrl", ["-l", "-p", "-x"], {
      env: { ...process.env, DISPLAY: process.env.DISPLAY || ":0" },
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const windows: DesktopWindow[] = [];
    for (const raw of out.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const match = /^(\S+)\s+\S+\s+(\d+)\s+(\S+)\s+\S+\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, id, pidStr, wmClass, title] = match;
      const pid = Number(pidStr);
      let cmdline = "";
      if (pid > 0) {
        try {
          cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
        } catch {
          cmdline = "";
        }
      }
      const info = classifyDesktopProcess(cmdline, wmClass);
      if (info) {
        windows.push({ id, pid, wmClass, title: title.trim(), ...info });
      }
    }
    return windows;
  } catch {
    return [];
  }
}

export function activateDesktopWindow(winId: string): void {
  execFileSync("wmctrl", ["-i", "-a", winId], {
    env: { ...process.env, DISPLAY: process.env.DISPLAY || ":0" },
    timeout: 1500,
    stdio: ["ignore", "ignore", "ignore"],
  });
}

export function activateMacDesktopApp(appName: string): void {
  execFileSync("osascript", ["-e", `tell application ${JSON.stringify(appName)} to activate`], {
    timeout: 1500,
    stdio: ["ignore", "ignore", "ignore"],
  });
}

export function cleanSnippet(text: string, maxLen = 140): string | null {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\u00b7/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function readTail(filePath: string): { text: string; mtimeMs: number } | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return null;
    const len = Math.min(stat.size, TAIL_BYTES);
    const start = Math.max(0, stat.size - len);
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      const raw = buf.toString("utf8");
      const text = start > 0 ? raw.slice(raw.indexOf("\n") + 1) : raw;
      return { text, mtimeMs: stat.mtimeMs };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function parseAgyTranscript(
  text: string,
  mtimeMs: number,
  nowMs: number,
): { state: ExternalHeadState; lastLine: string | null; updatedAt_ms: number } {
  const lines = text.split("\n").filter((l) => l.trim().startsWith("{"));
  let lastLine: string | null = null;
  let lastType = "";
  let lastHasTools = false;
  let lastStatus = "";
  let updatedAt = mtimeMs;

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const entry = JSON.parse(lines[i]) as Record<string, unknown>;
      if (!lastType) {
        lastType = String(entry.type ?? "");
        lastStatus = String(entry.status ?? "");
        lastHasTools = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
        if (typeof entry.created_at === "string") {
          const parsed = Date.parse(entry.created_at);
          if (Number.isFinite(parsed)) updatedAt = Math.max(updatedAt, parsed);
        }
      }
      if (!lastLine && entry.type === "PLANNER_RESPONSE" && typeof entry.content === "string") {
        lastLine = cleanSnippet(entry.content);
      }
      if (lastLine && lastType) break;
    } catch {
      continue;
    }
  }

  const age = Math.max(0, nowMs - updatedAt);
  let state: ExternalHeadState = "idle";
  if (lastStatus && lastStatus !== "DONE") {
    state = "working";
  } else if (age <= WORKING_WINDOW_MS && (lastHasTools || lastType === "GENERIC")) {
    state = "working";
  } else if (age <= WAITING_WINDOW_MS) {
    state = "waiting";
  }

  return { state, lastLine, updatedAt_ms: updatedAt };
}

export function parseClaudeTranscript(
  text: string,
  mtimeMs: number,
  nowMs: number,
): { state: ExternalHeadState; lastLine: string | null; updatedAt_ms: number } {
  const lines = text.split("\n").filter((l) => l.trim().startsWith("{"));
  let lastLine: string | null = null;
  let sawStopHook = false;
  let lastAssistantHadTool = false;
  let checkedLatest = false;

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const entry = JSON.parse(lines[i]) as Record<string, unknown>;
      if (!checkedLatest && entry.type === "system" && entry.subtype === "stop_hook_summary") {
        sawStopHook = true;
        checkedLatest = true;
        continue;
      }
      const msg = entry.message as Record<string, unknown> | undefined;
      if (msg && msg.role === "assistant" && Array.isArray(msg.content)) {
        if (!checkedLatest) {
          lastAssistantHadTool = msg.content.some(
            (b: unknown) => typeof b === "object" && b !== null && (b as Record<string, unknown>).type === "tool_use",
          );
          checkedLatest = true;
        }
        if (!lastLine) {
          for (let j = msg.content.length - 1; j >= 0; j--) {
            const block = msg.content[j] as Record<string, unknown>;
            if (block?.type === "text" && typeof block.text === "string") {
              lastLine = cleanSnippet(block.text);
              if (lastLine) break;
            }
          }
        }
        if (lastLine && checkedLatest) break;
      }
    } catch {
      continue;
    }
  }

  const age = Math.max(0, nowMs - mtimeMs);
  let state: ExternalHeadState = "idle";
  if (!sawStopHook && (lastAssistantHadTool || age <= WORKING_WINDOW_MS)) {
    state = "working";
  } else if (age <= WAITING_WINDOW_MS) {
    state = "waiting";
  }

  return { state, lastLine, updatedAt_ms: mtimeMs };
}

function findClaudeTranscriptPath(homeDir: string, sessionId: string): string | null {
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionId)) return null;
  const projectsDir = path.join(homeDir, ".claude", "projects");
  try {
    const dirs = fs.readdirSync(projectsDir, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const candidate = path.join(projectsDir, d.name, `${sessionId}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

function familyOf(agent: string): "claude" | "antigravity" | null {
  const lower = agent.toLowerCase();
  if (lower.includes("claude")) return "claude";
  if (lower.includes("antigravity") || lower.includes("agy")) return "antigravity";
  return null;
}

export function pickWindow(
  windows: DesktopWindow[],
  agent: string,
  profileName?: string | null,
  titleHint?: string | null,
): DesktopWindow | null {
  const fam = familyOf(agent);
  if (!fam) return null;
  const familyWins = windows.filter((w) => w.appFamily === fam);
  if (familyWins.length === 0) return null;
  const exact = profileName
    ? familyWins.filter((w) => (w.profileName ?? "").toLowerCase() === profileName.toLowerCase())
    : [];
  const pool = exact.length > 0 ? exact : familyWins;
  if (titleHint) {
    const tokens = titleHint
      .toLowerCase()
      .replace(/["'`]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !["antigravity", "claude", "phiên", "session"].includes(t));
    if (tokens.length > 0) {
      let best: DesktopWindow | null = null;
      let bestScore = 0;
      for (const w of pool) {
        const wt = w.title.toLowerCase();
        const score = tokens.reduce((acc, t) => acc + (wt.includes(t) ? 1 : 0), 0);
        if (score > bestScore) {
          bestScore = score;
          best = w;
        }
      }
      if (best) return best;
    }
  }
  return pool[0];
}

export function inspectExternalHeads(
  refs: ExternalHeadRef[],
  deps: ExternalHeadDeps = {},
): Record<string, ExternalHeadInfo> {
  const homeDir = deps.homeDir ?? os.homedir();
  const platform = deps.platform ?? process.platform;
  const nowMs = (deps.now ?? Date.now)();
  const windows = (deps.listWindows ?? (() => listDesktopWindows(platform)))();
  const out: Record<string, ExternalHeadInfo> = {};

  for (const ref of refs) {
    if (!ref.sessionId || out[ref.sessionId]) continue;
    const fam = familyOf(ref.agent);
    let parsed: { state: ExternalHeadState; lastLine: string | null; updatedAt_ms: number } | null = null;

    if (fam === "antigravity") {
      const agyPath = path.join(
        homeDir,
        ".gemini",
        "antigravity",
        "brain",
        ref.sessionId,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      const tail = readTail(agyPath);
      if (tail) parsed = parseAgyTranscript(tail.text, tail.mtimeMs, nowMs);
    } else if (fam === "claude") {
      const claudePath = findClaudeTranscriptPath(homeDir, ref.sessionId);
      if (claudePath) {
        const tail = readTail(claudePath);
        if (tail) parsed = parseClaudeTranscript(tail.text, tail.mtimeMs, nowMs);
      }
    }

    const win = pickWindow(windows, ref.agent, null, ref.name);
    const famWins = fam ? windows.filter((w) => w.appFamily === fam) : [];
    const distinctProfiles = new Set(famWins.map((w) => w.profileName ?? "default")).size;
    const baseName = fam === "antigravity" ? "Antigravity" : fam === "claude" ? "Claude" : ref.agent;
    const profileName = win?.profileName ?? null;
    const accountLabel = profileName && distinctProfiles > 1 ? `${baseName} - ${profileName}` : baseName;
    const canFocus = (platform === "linux" && win !== null) || (platform === "darwin" && fam !== null);

    out[ref.sessionId] = {
      sessionId: ref.sessionId,
      agent: ref.agent,
      accountLabel,
      profileName,
      state: parsed?.state ?? "idle",
      lastLine: parsed?.lastLine ?? null,
      updatedAt_ms: parsed?.updatedAt_ms ?? null,
      canFocus,
      windowOpen: win !== null || (platform === "darwin" && fam !== null),
      windowTitle: win?.title ?? null,
    };
  }

  return out;
}

export function focusExternalHead(
  req: { agent?: string; profileName?: string | null; title?: string | null },
  deps: ExternalHeadDeps = {},
): { ok: true; windowTitle: string } | { ok: false; reason: string } {
  const platform = deps.platform ?? process.platform;
  if (platform === "darwin") {
    const fam = familyOf(req.agent ?? "");
    if (!fam) return { ok: false, reason: "Không hỗ trợ cửa sổ cho agent này" };
    const appName = fam === "claude" ? "Claude" : "Antigravity";
    try {
      (deps.activateMacApp ?? activateMacDesktopApp)(appName);
      return { ok: true, windowTitle: appName };
    } catch {
      return { ok: false, reason: "Không chuyển được cửa sổ" };
    }
  }
  if (platform !== "linux") {
    return { ok: false, reason: "Không hỗ trợ chuyển cửa sổ trên hệ điều hành này" };
  }
  const windows = (deps.listWindows ?? (() => listDesktopWindows(platform)))();
  const win = pickWindow(windows, req.agent ?? "", req.profileName, req.title);
  if (!win) return { ok: false, reason: "Cửa sổ đang đóng" };
  try {
    (deps.activateWindow ?? activateDesktopWindow)(win.id);
    return { ok: true, windowTitle: win.title };
  } catch {
    return { ok: false, reason: "Không chuyển được cửa sổ" };
  }
}
