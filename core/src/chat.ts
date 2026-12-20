/** Hộp thoại (Tầng 2): Baton chạy agent ở chế độ có cấu trúc và đưa mọi thứ về một dạng sự kiện chung.
 *  Phần dịch (`translateClaude`) là hàm thuần; phần chạy tiến trình nằm ở `ChatSession`. */
import { randomUUID } from "node:crypto";
import { claudeOptions, type TurnSettings } from "./dialogModels.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dialogTokens, type SessionUsage } from "./usage.ts";
import { QUOTA_LIMITED_CLAUDE_CAP, QUOTA_LIMITED_CLAUDE_STOP, guardedClaude, cappedWeeklyCap } from "./policy.ts";
import { quotaFile } from "./accounts.ts";
import { writeReading, type Window } from "./quota.ts";
import { recordQuotaHit } from "./quotaHits.ts";
import type { DriverOpts } from "./drivers.ts";
import { agentPath, claudeMcpConfig, claudeStatusLineSettings, resolveBin, isEffort, type Effort } from "./agents.ts";
import { batonHome } from "./paths.ts";
import { uploadDir } from "./uploads.ts";

export type ChatEvent =
  | { t: "init"; sessionId: string; model: string; permissionMode: string }
  | { t: "turn_settings"; settings: TurnSettings }
  | { t: "user"; text: string }
  | { t: "text_delta"; text: string }
  | { t: "thinking_delta"; text: string }
  | { t: "text"; text: string; local?: boolean }
  | { t: "thinking" }
  | { t: "tool_use"; id: string; name: string; input: unknown }
  | { t: "tool_result"; id: string; output: string; isError: boolean }
  | { t: "permission"; options?: string[]; reqId: string; tool: string; input: unknown; toolUseId: string | null }
  | { t: "permission_done"; reqId: string; allow: boolean }
  | { t: "usage"; usage: SessionUsage }
  | { t: "turn_end"; usage?: SessionUsage; ok: boolean; costUsd: number | null; result: string }
  | { t: "state"; state: ChatState }
  /** shells, monitors or agents Claude still runs in the background; the turn can be over meanwhile */
  | { t: "background"; count: number }
  | { t: "error"; message: string };

/** `interrupted` is never set by a driver: chatRoutes reports it for a turn with no confirmed success and nothing running. */
export type ChatState = "idle" | "working" | "waiting" | "closed" | "interrupted";
export type Stamped = ChatEvent & { seq: number; at: number };

const isRec = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Claude print emits fractional utilization for each window. A partial
 * event can still trigger a stop, but cannot authorize another turn. */
export function streamLimits(windows: unknown) {
  if (!isRec(windows)) return null;
  const read = (w: unknown): Window | null => {
    if (!isRec(w) || typeof w.utilization !== "number" || !Number.isFinite(w.utilization) || w.utilization < 0) return null;
    const raw = w.utilization * 100;
    const rounded = Number(raw.toFixed(6));
    // Normalise floating-point noise without promoting a partial window to exhausted.
    return { usedPercentage: rounded === 100 && raw < 100 ? raw : rounded, resetsAt_sec: typeof w.resetsAt === "number" ? w.resetsAt : null };
  };
  const fiveHour = read(windows.five_hour), sevenDay = read(windows.seven_day);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

const resultText = (c: unknown): string => {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (isRec(b) && typeof b.text === "string" ? b.text : "")).join("");
  return "";
};

/** One stream-json line from `claude -p` → canonical events. Unknown lines give []. */
export function translateClaude(m: unknown): ChatEvent[] {
  if (!isRec(m)) return [];
  if (m.type === "system" && m.subtype === "init") {
    return [{ t: "init", sessionId: String(m.session_id ?? ""), model: String(m.model ?? ""), permissionMode: String(m.permissionMode ?? "") }];
  }
  if (m.type === "system" && m.subtype === "background_tasks_changed") {
    return [{ t: "background", count: Array.isArray(m.tasks) ? m.tasks.length : 0 }];
  }
  if (m.type === "stream_event" && isRec(m.event) && m.event.type === "content_block_delta" && isRec(m.event.delta)) {
    const d = m.event.delta;
    if (d.type === "text_delta" && typeof d.text === "string") return [{ t: "text_delta", text: d.text }];
    if (d.type === "thinking_delta") return [{ t: "thinking_delta", text: typeof d.thinking === "string" ? d.thinking : "" }];
    return [];
  }
  if (m.type === "assistant" && isRec(m.message) && Array.isArray(m.message.content)) {
    const out: ChatEvent[] = [];
    for (const b of m.message.content) {
      if (!isRec(b)) continue;
      if (b.type === "text" && typeof b.text === "string" && b.text !== "") out.push({ t: "text", text: b.text });
      else if (b.type === "thinking") out.push({ t: "thinking" });
      else if (b.type === "tool_use") out.push({ t: "tool_use", id: String(b.id), name: String(b.name), input: b.input ?? {} });
    }
    return out;
  }
  if (m.type === "user" && isRec(m.message) && Array.isArray(m.message.content)) {
    return m.message.content
      .filter((b: unknown) => isRec(b) && b.type === "tool_result")
      .map((b: Record<string, any>) => ({ t: "tool_result" as const, id: String(b.tool_use_id), output: resultText(b.content), isError: b.is_error === true }));
  }
  if (m.type === "control_request" && isRec(m.request) && m.request.subtype === "can_use_tool") {
    return [{ t: "permission", reqId: String(m.request_id), tool: String(m.request.tool_name), input: m.request.input ?? {}, toolUseId: typeof m.request.tool_use_id === "string" ? m.request.tool_use_id : null }];
  }
  if (m.type === "result") {
    return [{ t: "turn_end", ...(m.usage ? {usage: dialogTokens("claude", m.usage, m.num_turns || 1)} : {}), ok: m.subtype === "success" && m.is_error !== true, costUsd: typeof m.total_cost_usd === "number" ? m.total_cost_usd : null, result: typeof m.result === "string" ? m.result : "" }];
  }
  return [];
}

export const claudeChatArgv = (o: { model?: string | null; effort?: Effort | null; mode?: string | null; resume?: string | null; sessionId?: string | null }): string[] => {
  const a = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompts", "host", "--permission-prompt-tool", "stdio", "--permission-mode", o.mode || "default"];
  a.push("--add-dir", uploadDir()); // pasted images are read from here without a permission card per image
  if (o.model) a.push("--model", o.model);
  if (o.effort) a.push("--effort", o.effort);
  if (o.resume) a.push("--resume", o.resume);
  else if (o.sessionId) a.push("--session-id", o.sessionId);
  return a;
};

export const chatDir = (): string => path.join(batonHome(), "chat");
const logFile = (id: string): string => path.join(chatDir(), `${id}.jsonl`);

export function readChatLog(id: string): Stamped[] {
  const f = logFile(id);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as Stamped];
    } catch {
      return [];
    }
  });
}

/** Only identical shell executions in a live driver can share a user decision.
 * Keep flags, working directory and permission context. Never match by prefix. */
export function commandKey(input: unknown, scope: unknown): string | null {
  if (!isRec(input) || typeof input.command !== "string" || !input.command.trim()) return null;
  const { description, ...execution } = input;
  return JSON.stringify([execution, scope]);
}

export class ChatSession {
  readonly id: string;
  readonly cwd: string;
  readonly agent = "claude";
  state: ChatState = "idle";
  background = 0;
  events: Stamped[] = [];
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private listeners = new Set<(e: Stamped) => void>();
  private allowedCommands = new Set<string>();
  private pending = new Map<string, { key: string | null; tool: string; input: unknown; updatedPermissions: object[] }>();
  private change: { id: string; apply: () => void; fail: (message: string) => void; timer: NodeJS.Timeout } | null = null;
  dialogOptions() { return claudeOptions; }

  private spawnArgs: { bin: string; env: NodeJS.ProcessEnv; model?: string | null; effort?: Effort | null; mode?: string | null };

  private readonly opts: DriverOpts;
  constructor(o: DriverOpts) {
    this.opts = o;
    this.id = o.id;
    this.cwd = o.cwd;
    const bin = o.bin ?? resolveBin("claude") ?? "claude";
    this.events = readChatLog(o.id);
    this.spawnArgs = { bin, model: o.model, effort: o.effort, mode: o.mode, env: { ...process.env, PATH: agentPath(), ...o.env } };
  }

  get nextSeq(): number {
    return this.events.length ? this.events[this.events.length - 1].seq + 1 : 1;
  }

  notice(text: string) { this.emit({ t: "text", text, local: true }); }

  private emit(e: ChatEvent): void {
    const s = { ...e, seq: this.nextSeq, at: Date.now() } as Stamped;
    this.events.push(s);
    // Deltas are only for the live view; the full block that follows is what is kept on disk.
    if (s.t !== "text_delta" && s.t !== "thinking_delta") {
      mkdirSync(chatDir(), { recursive: true });
      appendFileSync(logFile(this.id), JSON.stringify(s) + "\n");
    }
    for (const l of this.listeners) l(s);
  }

  private setState(s: ChatState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit({ t: "state", state: s });
  }

  subscribe(fn: (e: Stamped) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Events after `since`, without the transient deltas. */
  backlog(since = 0): Stamped[] {
    return this.events.filter((e) => e.seq > since && e.t !== "text_delta" && e.t !== "thinking_delta");
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc;
    // Once a turn has been sent the conversation exists on disk, so a restart resumes it.
    const { nativeAfter = 0, nativeId = this.id, login, mcp } = this.opts;
    const init = this.events.findLast(e => e.t === "init" && e.seq > nativeAfter);
    const started = this.events.some((e) => e.seq > nativeAfter && (e.t === "init" || e.t === "turn_end" && e.ok));
    const argv = claudeChatArgv({ model: this.spawnArgs.model, effort: this.spawnArgs.effort, mode: this.spawnArgs.mode, ...(started ? { resume: init?.t === "init" && init.sessionId || nativeId } : { sessionId: nativeId }) });
    if (login) argv.push("--settings", claudeStatusLineSettings(quotaFile(login)));
    if (mcp) argv.push("--strict-mcp-config", "--mcp-config=" + claudeMcpConfig(mcp));
    const p = spawn(this.spawnArgs.bin, argv, { cwd: this.cwd, env: this.spawnArgs.env, stdio: ["pipe", "pipe", "pipe"] });
    this.allowedCommands.clear();
    this.proc = p;
    this.buf = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (c: string) => {
      if (this.proc !== p) return;
      this.buf += c;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (isRec(msg) && msg.type === "control_response" && this.change && msg.response?.request_id === this.change.id) {
          const change = this.clearChange()!;
          if (msg.response.subtype === "success") change.apply();
          else change.fail(String(msg.response.error ?? "Claude từ chối đổi cấu hình."));
          continue;
        }
        if (login && isRec(msg) && msg.type === "rate_limit_event") {
          const info = msg.rate_limit_info;
          const now = new Date();
          const weeklyCap = cappedWeeklyCap(login, now);
          if (weeklyCap !== undefined && info?.status === "rejected") {
            recordQuotaHit(login.key, typeof info.resetsAt === "number" ? info.resetsAt : null, "chat " + this.id, now.getTime());
            this.emit({ t: "error", message: "Usage limit reached." });
            this.close();
            return;
          }
          const limits = streamLimits(info?.unifiedWindows) ?? streamLimits({[info?.rateLimitType]:info});
          if (limits) {
            const reached = (limit: number) => (limits.fiveHour?.usedPercentage ?? 0) >= limit ||
              (limits.sevenDay?.usedPercentage ?? 0) >= (weeklyCap ?? limit);
            if ((limits.fiveHour && limits.sevenDay) || reached(QUOTA_LIMITED_CLAUDE_CAP)) {
              try { writeReading("claude", limits, now.getTime(), quotaFile(login)); }
              catch (error) { console.error("Claude quota", error); }
            }
            if (guardedClaude(login) && reached(QUOTA_LIMITED_CLAUDE_STOP)) {
              this.close();
              return;
            }
          }
        }
        for (const e of translateClaude(msg)) {
          if (e.t === "permission" && isRec(msg)) {
            // Keep suggestions private to this live request, out of the chat log and SSE.
            const suggestions: unknown = msg.request.permission_suggestions;
            const updatedPermissions = Array.isArray(suggestions)
              ? suggestions.filter(isRec).filter(s => (s.type === "addRules" && s.behavior === "allow") || s.type === "addDirectories")
                .map(s => ({ ...s, destination: "session" }))
              : [];
            const key = e.tool === "Bash" ? commandKey(e.input, [
              msg.request.blocked_path, msg.request.agent_id, msg.request.decision_reason,
            ]) : null;
            if (key && this.allowedCommands.has(key)) {
              // A repeat may execute again, but never apply new permission suggestions silently.
              this.replyPermission(e.reqId, { behavior: "allow", updatedInput: e.input });
              continue;
            }
            this.pending.set(e.reqId, { key, tool: e.tool, input: e.input, updatedPermissions });
          }
          if (e.t === "background") this.background = e.count;
          this.emit(e);
          if (e.t === "permission") this.setState("waiting");
          else if (e.t === "init" && this.state === "idle") this.setState("working"); // Claude woke itself for a background result
          else if (e.t === "turn_end") this.setState("idle");
        }
      }
    });
    let err = "";
    p.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-2000)));
    p.on("error", (e) => this.emit({ t: "error", message: e.message }));
    p.on("close", (code) => {
      if (this.proc !== p) return;
      this.clearChange();
      this.proc = null;
      this.background = 0;
      this.pending.clear();
      if (code !== 0 && code !== null && this.state !== "closed") this.emit({ t: "error", message: err.trim() || `claude exited with ${code}` });
      this.setState("closed");
    });
    return p;
  }

  private clearChange() {
    const change = this.change;
    if (change) clearTimeout(change.timer);
    this.change = null;
    return change;
  }

  send(text: string, _paths?: readonly string[], settings?: TurnSettings): void {
    const p = this.ensure();
    this.emit({ t: "user", text });
    this.setState("working");
    const writeUser = () => p.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    if (!settings || (settings.model === this.spawnArgs.model && (!settings.effort || settings.effort === this.spawnArgs.effort))) {
      writeUser();
      return;
    }
    const id = randomUUID();
    const fail = (message: string) => {
      this.emit({ t: "error", message });
      this.emit({ t: "turn_end", ok: false, costUsd: null, result: "" });
      this.setState("idle");
    };
    this.change = { id, fail, apply: () => {
      this.spawnArgs.model = settings.model;
      if (isEffort(settings.effort)) this.spawnArgs.effort = settings.effort;
      this.emit({ t: "turn_settings", settings: { model: settings.model, effort: this.spawnArgs.effort ?? undefined } });
      writeUser();
    }, timer: setTimeout(() => {
      this.clearChange();
      // Detach a process that might apply the request late. Its next turn resumes from disk.
      this.close();
      fail("Claude chưa xác nhận model và effort. Hãy gửi lại tin nhắn.");
    }, 15000) };
    p.stdin.write(JSON.stringify({ type: "control_request", request_id: id, request: {
      subtype: "apply_flag_settings", settings: { model: settings.model, effortLevel: settings.effort },
    } }) + "\n");
  }

  private replyPermission(reqId: string, response: object) {
    this.proc?.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: reqId, response } }) + "\n");
  }

  answer(reqId: string, allow: boolean, message = "Huy từ chối lệnh này.", answers?: Record<string, string>): boolean {
    const perm = this.pending.get(reqId);
    if (!this.proc || !perm) return false;
    const updatedInput = perm.tool === "AskUserQuestion" && answers && isRec(perm.input)
      ? { ...perm.input, answers } : perm.input;
    this.replyPermission(reqId, allow
      ? { behavior: "allow", updatedInput, updatedPermissions: perm.updatedPermissions }
      : { behavior: "deny", message });
    this.pending.delete(reqId);
    if (perm.key) {
      if (allow) this.allowedCommands.add(perm.key);
      else this.allowedCommands.delete(perm.key);
    }
    this.emit({ t: "permission_done", reqId, allow });
    this.setState(this.pending.size ? "waiting" : "working");
    return true;
  }

  interrupt(): boolean {
    if (!this.proc) return false;
    const change = this.clearChange();
    if (change) {
      this.close();
      change.fail("Đã dừng trước khi gửi tin nhắn.");
      return true;
    }
    this.proc.stdin.write(JSON.stringify({ type: "control_request", request_id: `int-${Date.now()}`, request: { subtype: "interrupt" } }) + "\n");
    return true;
  }

  close(): void {
    this.clearChange();
    this.pending.clear();
    this.background = 0;
    this.setState("closed");
    this.proc?.kill("SIGTERM");
    this.proc = null;
  }
}
