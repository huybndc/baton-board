// A Claude session's conversation, read from its own JSONL transcript (no hooks needed). Other
// agents: Codex and Copilot are read by the history adapters (historyRoutes.liveTranscriptPage); the rest answer "not-supported" and the
// UI falls back to the terminal view.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { claudeProjectDir } from "./paths.ts";
import { agyConversationsDir, findAgyConversation } from "./usage.ts";

export interface Row {
  kind: "user" | "assistant" | "tool" | "unknown";
  text: string;
  clipped?: boolean;
  call?: boolean;
}
export interface Turn {
  at: string | null;
  rows: Row[];
}
export type View = { status: "ok"; turns: Turn[]; truncated: boolean } | { status: "none" } | { status: "too-large" } | { status: "not-supported" };
export interface Page {
  view: View;
  older: string | null;
}

const MAX_BYTES = 40 * 1024 * 1024;
const PAGE_TURNS = 30;
const CLIP = 4000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// Only tool rows are clipped: Huy has to read what was said in full to answer it.
const clip = (kind: Row["kind"], text: string, call?: boolean): Row => {
  const row: Row = kind === "tool" && text.length > CLIP ? { kind, text: text.slice(0, CLIP), clipped: true } : { kind, text };
  if (call) row.call = true;
  return row;
};

function briefInput(input: unknown): string {
  if (!isRecord(input)) return "";
  const v = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.description;
  return typeof v === "string" ? v.split("\n")[0].slice(0, 160) : "";
}

/** JSONL lines → turns; a turn starts at each user message that carries text (not a tool result). */
export function parseTurns(lines: string[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(e) || !isRecord(e.message) || e.isMeta === true) continue;
    const at = typeof e.timestamp === "string" ? e.timestamp : null;
    const content = e.message.content;
    const parts: unknown[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    if (e.type === "user") {
      const texts = parts.filter((p) => isRecord(p) && p.type === "text" && typeof p.text === "string").map((p) => (p as { text: string }).text);
      const text = texts.join("\n").trim();
      if (!text || text.startsWith("<command-") || text.startsWith("<local-command") || /^\[Request interrupted\b/i.test(text)) continue;
      cur = { at, rows: [clip("user", text)] };
      turns.push(cur);
    } else if (e.type === "assistant") {
      const added: Row[] = [];
      for (const p of parts) {
        if (!isRecord(p)) continue;
        if (p.type === "text" && typeof p.text === "string" && p.text.trim()) added.push(clip("assistant", p.text.trim()));
        else if (p.type === "tool_use" && typeof p.name === "string") added.push(clip("tool", `${p.name} ${briefInput(p.input)}`.trim(), true));
      }
      if (added.length > 0) {
        if (!cur) {
          cur = { at, rows: [] };
          turns.push(cur);
        }
        cur.rows.push(...added);
      }
    }
  }
  return turns;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The text of the last assistant message ("" when there is none). One message may span several
 *  lines (one per content block), tied by its id; subagent (sidechain) messages do not count. */
export function claudeFinal(sessionId: string, cwd: string, home: string | null = null): string {
  let lines: string[];
  try {
    lines = readFileSync(path.join(claudeProjectDir(cwd, home), `${sessionId}.jsonl`), "utf8").split("\n");
  } catch {
    return "";
  }
  const texts: string[] = [];
  let id: unknown;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let e: unknown;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!isRecord(e) || e.type !== "assistant" || e.isSidechain === true || !isRecord(e.message)) continue;
    const m = e.message;
    if (texts.length > 0 && (id === undefined || m.id !== id)) break;
    const parts: unknown[] = Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }];
    const text = parts.flatMap((p) => (isRecord(p) && p.type === "text" && typeof p.text === "string" && p.text.trim() ? [p.text.trim()] : [])).join("\n");
    if (!text) continue;
    id = m.id;
    texts.unshift(text);
  }
  return texts.join("\n");
}

/** Last user prompt and last assistant message from a Claude JSONL transcript (0 tokens). */
export function claudeLastTurn(sessionId: string, cwd: string, home: string | null = null): { lastUser: string; lastAssistant: string } {
  const lastAssistant = claudeFinal(sessionId, cwd, home);
  let lines: string[];
  try {
    lines = readFileSync(path.join(claudeProjectDir(cwd, home), `${sessionId}.jsonl`), "utf8").split("\n");
  } catch {
    return { lastUser: "", lastAssistant };
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"user"')) continue;
    let e: unknown;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!isRecord(e) || e.type !== "user" || e.isMeta === true || e.isSidechain === true || !isRecord(e.message)) continue;
    const content = e.message.content;
    const parts: unknown[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    const text = parts
      .flatMap((p) => (isRecord(p) && p.type === "text" && typeof p.text === "string" && p.text.trim() ? [p.text.trim()] : []))
      .join("\n")
      .trim();
    if (!text || text.startsWith("<command-") || text.startsWith("<local-command") || /^\[Request interrupted\b/i.test(text)) continue;
    return { lastUser: text, lastAssistant };
  }
  return { lastUser: "", lastAssistant };
}

export function transcriptPage(sessionId: string, cwd: string | null, agent: string | null, older: string | null, home: string | null = null): Page {
  if (agent && agent !== "claude") return { view: { status: "not-supported" }, older: null };
  if (!cwd || !UUID_RE.test(sessionId)) return { view: { status: "none" }, older: null };
  const file = path.join(claudeProjectDir(cwd, home), `${sessionId}.jsonl`);
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return { view: { status: "none" }, older: null };
  }
  if (size > MAX_BYTES) return { view: { status: "too-large" }, older: null };
  const turns = parseTurns(readFileSync(file, "utf8").split("\n"));
  const end = older !== null && /^\d+$/.test(older) ? Math.min(Number(older), turns.length) : turns.length;
  const start = Math.max(0, end - PAGE_TURNS);
  return { view: { status: "ok", turns: turns.slice(start, end), truncated: start > 0 }, older: start > 0 ? String(start) : null };
}

function briefAgyInput(input: unknown): string {
  if (!isRecord(input)) return "";
  const v =
    input.Path ??
    input.CommandLine ??
    input.file_path ??
    input.path ??
    input.command ??
    input.query ??
    input.url ??
    input.Description ??
    input.ToolName ??
    input.Prompt;
  return typeof v === "string" ? v.split("\n")[0].slice(0, 160) : "";
}

function stripUserRequestTag(raw: string): string {
  const m = raw.trim().match(/^<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>(?:\s*<ADDITIONAL_METADATA>[\s\S]*<\/ADDITIONAL_METADATA>)?$/);
  return (m ? m[1] : raw).trim();
}

/** Antigravity transcript.jsonl lines → turns (USER_INPUT + PLANNER_RESPONSE). */
export function parseAgyTurns(lines: string[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(e)) continue;
    const at = typeof e.created_at === "string" ? e.created_at : null;
    if (e.type === "USER_INPUT" && typeof e.content === "string") {
      const text = stripUserRequestTag(e.content);
      if (!text) continue;
      cur = { at, rows: [clip("user", text)] };
      turns.push(cur);
    } else if (e.type === "PLANNER_RESPONSE") {
      const added: Row[] = [];
      if (Array.isArray(e.tool_calls)) {
        for (const tc of e.tool_calls) {
          if (!isRecord(tc) || typeof tc.name !== "string") continue;
          added.push(clip("tool", `${tc.name} ${briefAgyInput(tc.arguments ?? tc.args)}`.trim(), true));
        }
      }
      if (typeof e.content === "string" && e.content.trim()) {
        added.push(clip("assistant", e.content.trim()));
      }
      if (added.length > 0) {
        if (!cur) {
          cur = { at, rows: [] };
          turns.push(cur);
        }
        cur.rows.push(...added);
      }
    }
  }
  return turns;
}

export function agyTranscriptFile(nativeId: string, home: string | null): string {
  return path.join(agyConversationsDir(home), "..", "brain", nativeId, ".system_generated", "logs", "transcript.jsonl");
}

export function agyTranscriptPage(cwd: string | null, sinceMs: number, older: string | null, home: string | null = null, nativeId?: string): Page {
  if (!cwd) return { view: { status: "none" }, older: null };
  const dbFile = nativeId ? null : findAgyConversation(cwd, sinceMs, agyConversationsDir(home));
  // Legacy terminal clients fall back to the screen without a linked conversation.
  if (!nativeId && !dbFile) return { view: { status: "not-supported" }, older: null };
  const file = agyTranscriptFile(nativeId ?? path.basename(dbFile!, ".db"), home);
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return { view: { status: "none" }, older: null };
  }
  if (size > MAX_BYTES) return { view: { status: "too-large" }, older: null };
  const turns = parseAgyTurns(readFileSync(file, "utf8").split("\n"));
  if (turns.length === 0) return { view: { status: "none" }, older: null };
  const end = older !== null && /^\d+$/.test(older) ? Math.min(Number(older), turns.length) : turns.length;
  const start = Math.max(0, end - PAGE_TURNS);
  return { view: { status: "ok", turns: turns.slice(start, end), truncated: start > 0 }, older: start > 0 ? String(start) : null };
}
