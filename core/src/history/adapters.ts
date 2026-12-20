/** Lịch sử gộp: mỗi agent một bộ đọc, đưa file gốc (chỉ đọc) về một dạng chung.
 *  `Acc` nhận từng dòng JSON đã parse và gom thành một phiên; không bộ đọc nào ghi hay xoá file nguồn. */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

export type HistoryAgent = "claude" | "codex" | "copilot" | "gemini" | "antigravity";
export const HISTORY_AGENTS: HistoryAgent[] = ["claude", "codex", "copilot", "gemini", "antigravity"];

export interface HistoryTurn {
  role: "user" | "assistant" | "tool";
  text: string;
  at: number | null;
  /** tool turns: the tool name, a one-line input and whether it failed */
  tool?: string;
  input?: string;
  error?: boolean;
}

export interface Parsed {
  sid: string | null;
  cwd: string | null;
  title: string | null;
  startedAt: number | null;
  updatedAt: number | null;
  turns: HistoryTurn[];
  /** the claude session id a Baton chat ran, so the same conversation is not listed twice */
  link: string | null;
}

export type SourceKind = "cli" | "baton";
export interface SourceFile {
  agent: HistoryAgent;
  kind: SourceKind;
  file: string;
  /** the login folder it came from */
  home: string;
  /** a reader that only sees part of the conversation (Gemini, Antigravity) */
  partial: boolean;
  /** cwd the layout implies when the file itself has none */
  cwdHint?: string | null;
}

/** Login folders to read, per agent. Every list may hold the agent's own folder and its accounts' folders. */
export interface HistoryRoots {
  claude: string[];
  codex: string[];
  copilot: string[];
  gemini: string[];
  antigravity: string[];
  /** Baton's own chat logs (`<batonHome>/chat`) */
  baton: string[];
}

export const TEXT_MAX = 20_000;
const OUT_MAX = 2_000;
const IN_MAX = 300;

const isRec = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const ms = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
};
const textOf = (c: unknown): string => {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b === "string" ? b : isRec(b) && typeof b.text === "string" ? b.text : "")).join("");
  return "";
};
const oneLine = (v: unknown): string => {
  if (typeof v === "string") return clip(v.replace(/\s+/g, " ").trim(), IN_MAX);
  if (isRec(v)) {
    const pick = v.command ?? v.cmd ?? v.file_path ?? v.path ?? v.pattern ?? v.query ?? v.url ?? v.description;
    if (typeof pick === "string") return clip(pick.replace(/\s+/g, " ").trim(), IN_MAX);
    return clip(JSON.stringify(v), IN_MAX);
  }
  return "";
};
const EDIT_TOOL = /^(edit|write|multiedit|notebookedit|apply_patch|str_replace|create|replace|write_file)/i;
export const isEditTool = (name: string | undefined): boolean => !!name && EDIT_TOOL.test(name);

/** Text a CLI injects into the user turn (instructions, environment, hook notes): not something the person typed. */
const injected = (t: string): boolean => /^\s*(<[a-z_-]+[ >]|# AGENTS\.md|<\/|\[Request interrupted|Caveat:)/i.test(t);

export abstract class Acc {
  sid: string | null = null;
  cwd: string | null = null;
  title: string | null = null;
  startedAt: number | null = null;
  updatedAt: number | null = null;
  link: string | null = null;
  turns: HistoryTurn[] = [];
  protected tools = new Map<string, HistoryTurn>();
  abstract feed(m: Record<string, any>): void;
  /** a cheap test on the raw line: lines that cannot matter are never parsed (they hold most of the bytes) */
  want(_line: string): boolean {
    return true;
  }
  protected stamp(at: number | null): void {
    if (at === null) return;
    if (this.startedAt === null || at < this.startedAt) this.startedAt = at;
    if (this.updatedAt === null || at > this.updatedAt) this.updatedAt = at;
  }
  protected say(role: "user" | "assistant", text: string, at: number | null): void {
    if (text.trim() === "") return;
    if (role === "user" && injected(text)) return;
    this.turns.push({ role, text: clip(text, TEXT_MAX), at });
  }
  protected call(id: string, name: string, input: unknown, at: number | null): void {
    const t: HistoryTurn = { role: "tool", text: "", at, tool: name, input: oneLine(input) };
    this.turns.push(t);
    if (id) this.tools.set(id, t);
  }
  protected result(id: string, output: string, error = false): void {
    const t = this.tools.get(id);
    if (!t) return;
    t.text = clip(output, OUT_MAX);
    if (error) t.error = true;
  }
  done(): Parsed {
    if (!this.title) {
      const first = this.turns.find((t) => t.role === "user");
      this.title = first ? clip(first.text.replace(/\s+/g, " ").trim(), 80) : null;
    }
    return { sid: this.sid, cwd: this.cwd, title: this.title, startedAt: this.startedAt, updatedAt: this.updatedAt, turns: this.turns, link: this.link };
  }
}

class ClaudeAcc extends Acc {
  private aiTitle: string | null = null;
  private custom: string | null = null;
  want(l: string): boolean {
    return /"type":\s*"(user|assistant|ai-title|custom-title)"/.test(l);
  }
  feed(m: Record<string, any>): void {
    if (m.type === "custom-title" && typeof m.customTitle === "string") this.custom = m.customTitle;
    else if (m.type === "ai-title" && typeof m.aiTitle === "string") this.aiTitle = m.aiTitle;
    if (m.type !== "user" && m.type !== "assistant") return;
    if (typeof m.sessionId === "string") this.sid ??= m.sessionId;
    if (typeof m.cwd === "string") this.cwd ??= m.cwd;
    if (m.isSidechain === true || m.isMeta === true || !isRec(m.message)) return;
    const at = ms(m.timestamp);
    this.stamp(at);
    const c = m.message.content;
    if (m.type === "user") {
      if (typeof c === "string") return this.say("user", c, at);
      for (const b of Array.isArray(c) ? c : []) {
        if (!isRec(b)) continue;
        if (b.type === "text") this.say("user", String(b.text ?? ""), at);
        else if (b.type === "tool_result") this.result(String(b.tool_use_id), textOf(b.content), b.is_error === true);
      }
      return;
    }
    for (const b of Array.isArray(c) ? c : []) {
      if (!isRec(b)) continue;
      if (b.type === "text") this.say("assistant", String(b.text ?? ""), at);
      else if (b.type === "tool_use") this.call(String(b.id), String(b.name), b.input, at);
    }
  }
  done(): Parsed {
    this.title = this.custom ?? this.aiTitle;
    return super.done();
  }
}

class CodexAcc extends Acc {
  want(l: string): boolean {
    return /"type":\s*"(session_meta|response_item)"/.test(l);
  }
  feed(m: Record<string, any>): void {
    const p = m.payload;
    if (!isRec(p)) return;
    const at = ms(m.timestamp);
    if (m.type === "session_meta") {
      if (typeof p.id === "string") this.sid = p.id;
      if (typeof p.cwd === "string") this.cwd = p.cwd;
      return this.stamp(ms(p.timestamp) ?? at);
    }
    if (m.type !== "response_item") return;
    this.stamp(at);
    if (p.type === "message" && (p.role === "user" || p.role === "assistant")) this.say(p.role, textOf(p.content), at);
    else if (p.type === "function_call" || p.type === "custom_tool_call") this.call(String(p.call_id), String(p.name ?? "tool"), p.arguments ?? p.input, at);
    else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      const o = p.output;
      this.result(String(p.call_id), typeof o === "string" ? o : textOf(o) || JSON.stringify(o ?? ""));
    }
  }
}

class CopilotAcc extends Acc {
  want(l: string): boolean {
    return /"type":\s*"(session\.start|user\.message|assistant\.message|tool\.execution_start|tool\.execution_complete)"/.test(l);
  }
  feed(m: Record<string, any>): void {
    const d = m.data;
    if (!isRec(d)) return;
    const at = ms(m.timestamp);
    if (m.type === "session.start") {
      if (typeof d.sessionId === "string") this.sid = d.sessionId;
      if (isRec(d.context) && typeof d.context.cwd === "string") this.cwd = d.context.cwd;
      return this.stamp(ms(d.startTime) ?? at);
    }
    this.stamp(at);
    if (m.type === "user.message") this.say("user", typeof d.content === "string" ? d.content : "", at);
    else if (m.type === "assistant.message") this.say("assistant", typeof d.content === "string" ? d.content : "", at);
    else if (m.type === "tool.execution_start") this.call(String(d.toolCallId), String(d.toolName ?? "tool"), d.arguments, at);
    else if (m.type === "tool.execution_complete") this.result(String(d.toolCallId), textOf(isRec(d.result) ? d.result.content : ""), d.success === false);
  }
}

class GeminiAcc extends Acc {
  feed(m: Record<string, any>): void {
    if (typeof m.sessionId === "string") {
      this.sid = m.sessionId;
      return this.stamp(ms(m.startTime));
    }
    const at = ms(m.timestamp);
    if (m.type === "user" || m.type === "gemini") {
      this.stamp(at);
      this.say(m.type === "user" ? "user" : "assistant", textOf(m.content), at);
    }
  }
  done(): Parsed {
    // the first user line of a Gemini chat is the CLI's own session context
    const i = this.turns.findIndex((t) => t.role === "user" && /^<session_context>/.test(t.text.trim()));
    if (i >= 0) this.turns.splice(i, 1);
    return super.done();
  }
}

class BatonAcc extends Acc {
  private text: string[] = [];
  private flush(at: number | null): void {
    if (this.text.length) this.say("assistant", this.text.join(""), at);
    this.text = [];
  }
  feed(m: Record<string, any>): void {
    const at = ms(m.at);
    this.stamp(at);
    if (m.t === "init" && typeof m.sessionId === "string" && m.sessionId) this.link = m.sessionId;
    else if (m.t === "user") {
      this.flush(at);
      this.say("user", String(m.text ?? ""), at);
    } else if (m.t === "text") this.text.push(String(m.text ?? ""));
    else if (m.t === "tool_use") {
      this.flush(at);
      this.call(String(m.id), String(m.name), m.input, at);
    } else if (m.t === "tool_result") this.result(String(m.id), String(m.output ?? ""), m.isError === true);
    else if (m.t === "turn_end") this.flush(at);
  }
  done(): Parsed {
    this.flush(this.updatedAt);
    return super.done();
  }
}

export const makeAcc = (agent: HistoryAgent | "baton"): Acc => (agent === "claude" ? new ClaudeAcc() : agent === "codex" ? new CodexAcc() : agent === "copilot" ? new CopilotAcc() : agent === "gemini" ? new GeminiAcc() : new BatonAcc());

/** Read one JSONL file line by line (files reach 50MB; nothing is held but the compact turns). */
export async function parseJsonl(file: string, agent: HistoryAgent | "baton"): Promise<Parsed> {
  const acc = makeAcc(agent);
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.length < 2 || !acc.want(line)) continue;
    try {
      const m = JSON.parse(line);
      if (isRec(m)) acc.feed(m);
    } catch {
      // a half-written last line of a live session
    }
  }
  return acc.done();
}

const dirs = (d: string): string[] => {
  try {
    return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};
const files = (d: string, ext: string): string[] => {
  try {
    return readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(ext)).map((e) => path.join(d, e.name));
  } catch {
    return [];
  }
};

/** Every history file under the given roots. A missing folder gives nothing. */
export function listSources(roots: HistoryRoots): SourceFile[] {
  const out: SourceFile[] = [];
  const add = (agent: HistoryAgent, kind: SourceKind, file: string, home: string, partial = false, cwdHint: string | null = null): void => void out.push({ agent, kind, file, home, partial, cwdHint });
  for (const home of roots.claude) for (const p of dirs(path.join(home, "projects"))) for (const f of files(path.join(home, "projects", p), ".jsonl")) add("claude", "cli", f, home);
  for (const home of roots.codex) {
    const base = path.join(home, "sessions");
    for (const y of dirs(base)) for (const mo of dirs(path.join(base, y))) for (const d of dirs(path.join(base, y, mo))) for (const f of files(path.join(base, y, mo, d), ".jsonl")) add("codex", "cli", f, home);
  }
  for (const home of roots.copilot) {
    const base = path.join(home, "session-state");
    for (const id of dirs(base)) {
      const f = path.join(base, id, "events.jsonl");
      if (existsSync(f)) add("copilot", "cli", f, home);
    }
  }
  for (const home of roots.gemini) {
    const base = path.join(home, "tmp");
    for (const proj of dirs(base)) {
      let hint: string | null = null;
      try {
        hint = readFileSync(path.join(base, proj, ".project_root"), "utf8").trim() || null;
      } catch {
        // no project root file
      }
      for (const f of files(path.join(base, proj, "chats"), ".jsonl")) add("gemini", "cli", f, home, true, hint);
    }
  }
  for (const home of roots.antigravity) {
    for (const sub of ["antigravity-cli/implicit", "antigravity-cli/conversations", "antigravity/conversations"]) {
      for (const f of files(path.join(home, sub), ".pb")) add("antigravity", "cli", f, home, true);
    }
  }
  for (const dir of roots.baton) for (const f of files(dir, ".jsonl")) add("claude", "baton", f, dir);
  return out;
}

/** A Baton chat's agent and folder live in the `.meta.json` next to its log. */
export function batonMeta(file: string): { agent: HistoryAgent; cwd: string | null; title: string | null; id: string } {
  const id = path.basename(file, ".jsonl");
  try {
    const m = JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    const agent = HISTORY_AGENTS.includes(m.agent) ? (m.agent as HistoryAgent) : "claude";
    return { agent, cwd: typeof m.cwd === "string" ? m.cwd : null, title: typeof m.title === "string" ? m.title : null, id };
  } catch {
    return { agent: "claude", cwd: null, title: null, id };
  }
}

/** Antigravity keeps conversations as protobuf: only the id and the file time are known. */
export function parseAntigravityStub(file: string): Parsed {
  const id = path.basename(file, ".pb");
  const st = statSync(file);
  return { sid: id, cwd: null, title: `Hội thoại Antigravity ${id.slice(0, 8)}`, startedAt: st.birthtimeMs || st.mtimeMs, updatedAt: st.mtimeMs, turns: [], link: null };
}

/** cleanupPeriodDays of Claude Code's settings (null when unset: Claude's default is 30 days). */
export function claudeCleanupDays(home: string): number | null {
  try {
    const v = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8")).cleanupPeriodDays;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
