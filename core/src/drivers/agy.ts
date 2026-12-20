/** Driver hộp thoại cho Antigravity (`agy`, stream-json). Khác Claude: agy không có kênh hỏi quyền từng lệnh trong
 *  chế độ không giao diện — lệnh cần quyền bị từ chối tự động, hoặc chạy hết nếu bật `--dangerously-skip-permissions`. */
import { dialogTokens } from "../usage.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { agentPath, resolveBin } from "../agents.ts";
import { chatDir, readChatLog, type ChatEvent, type ChatState, type Stamped } from "../chat.ts";
import type { Driver, DriverOpts } from "../drivers.ts";

const isRec = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Stateful because agy streams text per step and only the end of the step says it is complete. */
export class AgyTranslator {
  private text = new Map<number, string>();
  private tools = new Set<number>();

  /** One stream-json line from `agy` → canonical events. Unknown lines give []. */
  translate(m: unknown): ChatEvent[] {
    if (!isRec(m)) return [];
    if (m.event === "init" && isRec(m.init)) {
      return [{ t: "init", sessionId: String(m.conversation_id ?? ""), model: String(m.init.model ?? ""), permissionMode: String(m.init.permission_mode ?? "") }];
    }
    if (m.event === "result" && isRec(m.result)) {
      const r = m.result;
      const out: ChatEvent[] = [];
      // Headless agy never asks; whatever needed permission was refused. Say so instead of hiding it.
      if (Array.isArray(r.denied_actions)) {
        for (const d of r.denied_actions) out.push({ t: "error", message: `agy tự từ chối quyền "${String(isRec(d) ? (d.display_name ?? d.action) : d)}" (chạy không hỏi được).` });
      }
      const ok = r.status === "SUCCESS";
      out.push({ t: "turn_end", ...(r.usage ? {usage:dialogTokens("antigravity",r.usage)} : {}), ok, costUsd: null, result: ok ? String(r.response ?? "") : String(r.error ?? r.status ?? "") });
      return out;
    }
    if (m.event !== "step_update" || !isRec(m.step_update)) return [];
    const s = m.step_update;
    const idx = Number(s.step_index);
    const done = s.state === "DONE";
    if (s.step_type === "agent_response") {
      const out: ChatEvent[] = [];
      const d = typeof s.text_delta === "string" && s.text_delta !== "None" ? s.text_delta : "";
      if (d !== "" && !done) out.push({ t: "text_delta", text: d });
      const acc = (this.text.get(idx) ?? "") + d;
      this.text.set(idx, acc);
      if (done) {
        this.text.delete(idx);
        if (isRec(s.usage) && Number(s.usage.thinking_tokens) > 0) out.push({ t: "thinking" });
        if (acc.trim() !== "") out.push({ t: "text", text: acc.trim() });
      }
      return out;
    }
    if (s.step_type === "tool") {
      const id = `${s.conversation_id ?? ""}:${idx}`;
      const info = isRec(s.tool_info) ? s.tool_info : {};
      const out: ChatEvent[] = [];
      if (!this.tools.has(idx)) {
        this.tools.add(idx);
        out.push({ t: "tool_use", id, name: String(s.tool_name ?? info.name ?? ""), input: info.parameters ?? {} });
      }
      if (s.state !== "ACTIVE") {
        this.tools.delete(idx);
        const output = typeof info.output === "string" ? info.output : "";
        const code = /exited with code (\d+)/.exec(output);
        out.push({ t: "tool_result", id, output, isError: !done || (code !== null && code[1] !== "0") });
      }
      return out;
    }
    return [];
  }
}

/** Baton mode → agy flags. agy has no per-command approval, so "default" means refuse what needs permission. */
export const agyModeArgs = (mode?: string | null): string[] => {
  if (mode === "plan" || mode === "accept-edits") return ["--mode", mode];
  if (mode === "auto" || mode === "bypassPermissions" || mode === "bypass" || mode === "yolo") return ["--dangerously-skip-permissions"];
  return [];
};

export const agyChatArgv = (o: { model?: string | null; mode?: string | null; conversation?: string | null; args?: string[] }): string[] => {
  const a = ["--input-format", "stream-json", "--output-format", "stream-json", ...agyModeArgs(o.mode), ...(o.args ?? [])];
  if (o.model) a.push("--model", o.model);
  if (o.conversation) a.push("--conversation", o.conversation);
  // `-p` must carry its value (`=`), otherwise it swallows the next flag as the prompt.
  a.push("-p=");
  return a;
};

export class AgyDriver implements Driver {
  readonly id: string;
  readonly cwd: string;
  state: ChatState = "idle";
  events: Stamped[];
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private tr = new AgyTranslator();
  private interrupted = false;
  private closing = false;
  private listeners = new Set<(e: Stamped) => void>();
  private o: DriverOpts;
  private bin: string;
  private env: NodeJS.ProcessEnv;

  constructor(o: DriverOpts) {
    this.o = o;
    this.id = o.id;
    this.cwd = o.cwd;
    this.bin = o.bin ?? resolveBin("agy") ?? "agy";
    this.env = { ...process.env, PATH: agentPath(), ...o.env };
    this.events = readChatLog(o.id);
  }

  private get nextSeq(): number {
    return this.events.length ? this.events[this.events.length - 1].seq + 1 : 1;
  }

  /** The agy conversation id, taken from the last init in the log so a restart can `--conversation` it. */
  private get conversation(): string | null {
    const i = [...this.events].reverse().find((e) => e.t === "init" && e.seq > (this.o.nativeAfter ?? 0));
    return i && i.t === "init" && i.sessionId ? i.sessionId : null;
  }

  notice(text: string) { this.emit({ t: "text", text, local: true }); }

  private emit(e: ChatEvent): void {
    const s = { ...e, seq: this.nextSeq, at: Date.now() } as Stamped;
    this.events.push(s);
    if (s.t !== "text_delta" && s.t !== "thinking_delta") {
      mkdirSync(chatDir(), { recursive: true });
      appendFileSync(path.join(chatDir(), `${this.id}.jsonl`), JSON.stringify(s) + "\n");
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

  backlog(since = 0): Stamped[] {
    return this.events.filter((e) => e.seq > since && e.t !== "text_delta" && e.t !== "thinking_delta");
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc;
    const argv = agyChatArgv({ model: this.o.model, mode: this.o.mode, args: this.o.args, conversation: this.conversation });
    const p = spawn(this.bin, argv, { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "pipe"] });
    this.proc = p;
    this.closing = false;
    this.tr = new AgyTranslator();
    this.buf = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (c: string) => {
      if (this.closing) return;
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
        for (const e of this.tr.translate(msg)) {
          // An interrupted turn ends as an error result; show it as a clean stop.
          this.emit(e.t === "turn_end" && this.interrupted && !e.ok ? { ...e, result: "Đã ngắt." } : e);
          // After SIGINT the result arrives before the child closes its pipes.
          // The close handler releases this process before inviting the next turn.
          if (e.t === "turn_end" && !this.interrupted) this.setState("idle");
        }
      }
    });
    let err = "";
    p.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-2000)));
    p.on("error", (e) => this.emit({ t: "error", message: e.message }));
    p.on("close", (code) => {
      if (this.proc === p) this.proc = null;
      if (this.closing) return;
      // agy exits non-zero after SIGINT, but the conversation lives on: the next send resumes it.
      if (this.interrupted) {
        this.interrupted = false;
        this.setState("idle");
        return;
      }
      if (code !== 0 && code !== null && this.state !== "closed") this.emit({ t: "error", message: err.trim() || `agy exited with ${code}` });
      this.setState("closed");
    });
    return p;
  }

  send(text: string): void {
    const p = this.ensure();
    this.emit({ t: "user", text });
    this.setState("working");
    p.stdin.write(JSON.stringify({ event: "user", message: { content: text } }) + "\n");
  }

  /** agy never emits permission requests, so there is nothing to answer. */
  answer(): boolean {
    return false;
  }

  interrupt(): boolean {
    if (!this.proc || this.state !== "working") return false;
    this.interrupted = true;
    this.proc.kill("SIGINT");
    return true;
  }

  close(): void {
    this.closing = true;
    this.setState("closed");
    this.proc?.kill("SIGTERM");
    this.proc = null;
  }
}
