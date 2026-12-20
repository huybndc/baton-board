/** Driver hộp thoại dùng chung cho agent nói ACP (Agent Client Protocol: JSON-RPC qua stdio), vd `copilot --acp`, `gemini --acp`.
 *  `translateAcpUpdate` / `translateAcpPermission` là hàm thuần; `AcpSession` chạy tiến trình và nói chuyện JSON-RPC. */
import { dialogTokens } from "../usage.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { agentPath, resolveBin } from "../agents.ts";
import { chatDir, commandKey, readChatLog, type ChatEvent, type ChatState, type Stamped } from "../chat.ts";
import { copilotModels } from "./copilotModels.ts";
import type { DialogModel, DialogOptions, TurnSettings } from "../dialogModels.ts";
import type { Driver, DriverOpts } from "../drivers.ts";

const isRec = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

const KIND_NAME: Record<string, string> = { execute: "Bash", edit: "Edit", read: "Read", search: "Search", fetch: "Fetch", delete: "Delete", move: "Move", think: "Think" };
const toolName = (tc: Record<string, any>): string => KIND_NAME[String(tc.kind)] ?? (typeof tc.title === "string" && tc.title ? tc.title : "Tool");

const blocksText = (content: unknown): string => {
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => {
      if (!isRec(b)) return "";
      if (b.type === "content" && isRec(b.content) && typeof b.content.text === "string") return b.content.text;
      if (b.type === "diff") return `${b.path ?? ""}`;
      return "";
    })
    .join("")
    .trim();
};

const rawOutputText = (o: unknown): string => {
  if (typeof o === "string") return o;
  if (isRec(o)) {
    if (typeof o.message === "string") return o.message;
    if (typeof o.content === "string") return o.content.trim();
  }
  return "";
};

/** The `update` of one `session/update` notification → canonical events. Text chunks stay deltas; the session joins them into blocks. */
export function translateAcpUpdate(u: unknown): ChatEvent[] {
  if (!isRec(u)) return [];
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return isRec(u.content) && typeof u.content.text === "string" && u.content.text !== "" ? [{ t: "text_delta", text: u.content.text }] : [];
    case "agent_thought_chunk":
      return isRec(u.content) && typeof u.content.text === "string" ? [{ t: "thinking_delta", text: u.content.text }] : [];
    case "tool_call": {
      const out: ChatEvent[] = [{ t: "tool_use", id: String(u.toolCallId), name: toolName(u), input: u.rawInput ?? (u.title ? { title: u.title } : {}) }];
      if (u.status === "completed" || u.status === "failed") out.push(...translateAcpUpdate({ ...u, sessionUpdate: "tool_call_update" }));
      return out;
    }
    case "tool_call_update":
      if (u.status !== "completed" && u.status !== "failed") return [];
      return [{ t: "tool_result", id: String(u.toolCallId), output: blocksText(u.content) || rawOutputText(u.rawOutput), isError: u.status === "failed" }];
    default:
      return [];
  }
}

/** `session/request_permission` params → canonical permission event. */
export function translateAcpPermission(id: unknown, p: unknown): ChatEvent | null {
  if (!isRec(p) || !isRec(p.toolCall)) return null;
  const tc = p.toolCall;
  const options = Array.isArray(p.options) ? p.options.filter(isRec).map(o => o.name).filter((name): name is string => typeof name === "string") : [];
  return { t: "permission", ...(options.length ? { options } : {}), reqId: String(id), tool: toolName(tc), input: tc.rawInput ?? (tc.title ? { title: tc.title } : {}), toolUseId: typeof tc.toolCallId === "string" ? tc.toolCallId : null };
}

/** The option to send back for allow / reject; undefined when the agent offered none of that kind. */
export function pickOption(options: unknown, allow: boolean): string | undefined {
  const list = Array.isArray(options) ? options.filter(isRec) : [];
  // ACP allow_always alone does not guarantee that the grant expires with the session.
  if (allow) {
    const session = list.find(o => o.kind === "allow_session" || o.kind === "allow_for_session" ||
      (o.kind === "allow_always" && (o.scope === "session" || /^(?:allow|approve) for (?:this|the) session$/i.test(o.name))));
    if (session) return String(session.optionId);
  }
  const kinds = allow ? ["allow_once"] : ["reject_once", "reject_always"];
  for (const k of kinds) {
    const o = list.find((x) => x.kind === k);
    if (o) return String(o.optionId);
  }
  return undefined;
}

export interface AcpConfig {
  /** Binary name to look up when `DriverOpts.bin` is not given. */
  bin: string;
  argv: string[];
  /** Wording for errors, e.g. "copilot". */
  label: string;
}

interface Pending {
  key: string | null;
  rpcId: unknown;
  options: unknown;
}

export class AcpSession implements Driver {
  readonly id: string;
  readonly cwd: string;
  state: ChatState = "idle";
  events: Stamped[] = [];
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<string> | null = null;
  private buf = "";
  private nextRpc = 1;
  private calls = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private listeners = new Set<(e: Stamped) => void>();
  private allowedCommands = new Set<string>();
  private pending = new Map<string, Pending>();
  private acpId: string | null = null;
  private text = "";
  private thinking = false;
  private turn: Promise<void> = Promise.resolve();
  private inTurn = false;
  private replaying = false;
  private bin: string;
  private env: NodeJS.ProcessEnv;
  private o: DriverOpts;
  private cfg: AcpConfig;

  constructor(o: DriverOpts, cfg: AcpConfig) {
    this.o = o;
    this.cfg = cfg;
    this.id = o.id;
    this.cwd = o.cwd;
    this.bin = o.bin ?? resolveBin(cfg.bin) ?? cfg.bin;
    this.env = { ...process.env, PATH: agentPath(), ...o.env };
    this.events = readChatLog(o.id);
    const init = [...this.events].reverse().find((e) => e.t === "init" && e.seq > (o.nativeAfter ?? 0));
    this.acpId = init && init.t === "init" ? init.sessionId : null;
  }

  get nextSeq(): number {
    return this.events.length ? this.events[this.events.length - 1].seq + 1 : 1;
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

  /** Close the open text / thinking block so it lands in the log before whatever comes next. */
  private flush(): string {
    const text = this.text;
    if (this.thinking) this.emit({ t: "thinking" });
    if (text) this.emit({ t: "text", text });
    this.text = "";
    this.thinking = false;
    return text;
  }

  private write(o: object): void {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
  }

  private call(method: string, params: object): Promise<any> {
    const id = this.nextRpc++;
    return new Promise((ok, fail) => {
      if (!this.proc) return fail(new Error(`${this.cfg.label} chưa chạy`));
      this.calls.set(id, { ok, fail });
      this.write({ id, method, params });
    });
  }

  private onLine(line: string): void {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRec(m)) return;
    if (m.method === undefined && m.id !== undefined) {
      const c = this.calls.get(Number(m.id));
      this.calls.delete(Number(m.id));
      if (c) m.error ? c.fail(new Error(String(m.error.message ?? "lỗi ACP"))) : c.ok(m.result);
      return;
    }
    if (m.method === "session/update") {
      if (m.params?.update?.sessionUpdate === "config_option_update") this.readOptions(m.params.update);
      if (this.replaying || !this.inTurn || !isRec(m.params)) return;
      const evs = translateAcpUpdate(m.params.update);
      for (const e of evs) {
        if (e.t === "text_delta") {
          if (this.thinking && !this.text) {
            this.emit({ t: "thinking" });
            this.thinking = false;
          }
          this.text += e.text;
        } else if (e.t === "thinking_delta") this.thinking = true;
        else this.flush();
        this.emit(e);
      }
      return;
    }
    if (m.method === "session/request_permission") {
      const e = translateAcpPermission(m.id, m.params);
      if (!e || e.t !== "permission") {
        this.write({ id: m.id, result: { outcome: { outcome: "cancelled" } } });
        return;
      }
      this.flush();
      const { toolCall, sessionId, options } = m.params;
      const key = toolCall.kind === "execute" && sessionId === this.acpId
        ? commandKey(toolCall.rawInput, [sessionId, toolCall.locations, options]) : null;
      const optionId = key && this.allowedCommands.has(key) && pickOption(options, true);
      if (optionId) {
        this.write({ id: m.id, result: { outcome: { outcome: "selected", optionId } } });
        return;
      }
      this.pending.set(e.reqId, { key, rpcId: m.id, options });
      this.emit(e);
      this.setState("waiting");
      return;
    }
    // Client-side capabilities (fs, terminal) are not offered, so anything else the agent asks is refused.
    if (m.method !== undefined && m.id !== undefined) this.write({ id: m.id, error: { code: -32601, message: "not supported" } });
  }

  private options: DialogOptions = { models: [], current: { model: "" } };
  private catalog?: Promise<DialogModel[]>;
  private modelConfigId?: string;
  private effortConfigId?: string;

  private readOptions(response: any): void {
    const configs = response?.configOptions ?? [];
    const model = configs.find((c: any) => c.category === "model");
    const effort = configs.find((c: any) => c.category === "thought_level");
    const current = model?.currentValue ?? response?.models?.currentModelId;
    if (typeof current !== "string") return;
    this.modelConfigId = model?.id;
    this.effortConfigId = effort?.id;
    const available = model?.options ?? response.models?.availableModels ?? [];
    const models = new Map<string, DialogOptions["models"][number]>();
    for (const item of available) {
      const id = item.value ?? item.modelId;
      if (typeof id !== "string" || item._meta?.copilotEnablement === "disabled") continue;
      // ACP advertises thought levels for its current model only.
      const efforts = id === current ? (effort?.options ?? []).map((o: any) => o.value) : [];
      models.set(id, { id, label: item.name || id, efforts, defaultEffort: id === current ? effort?.currentValue : undefined });
    }
    this.options = { models: [...models.values()], current: { model: current, effort: effort?.currentValue } };
  }

  async dialogOptions(): Promise<DialogOptions> {
    if (this.cfg.label !== "copilot") return this.options;
    this.catalog ??= copilotModels(this.bin, this.cwd, this.env).catch(error => {
      this.catalog = undefined;
      if (this.options.models.length) return this.options.models;
      throw error;
    });
    return { models: await this.catalog, current: this.options.current };
  }

  private spawnProc(): void {
    const p = spawn(this.bin, this.cfg.argv, { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "pipe"] });
    this.allowedCommands.clear();
    this.proc = p;
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (c: string) => {
      if (this.proc !== p) return;
      this.buf += c;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    let err = "";
    p.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-2000)));
    p.on("error", (e) => this.emit({ t: "error", message: e.message }));
    p.on("close", (code) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.starting = null;
      this.pending.clear();
      for (const c of this.calls.values()) c.fail(new Error(`${this.cfg.label} đã dừng`));
      this.calls.clear();
      if (code !== 0 && code !== null && this.state !== "closed") this.emit({ t: "error", message: err.trim() || `${this.cfg.label} exited with ${code}` });
      this.setState("closed");
    });
  }

  /** Start the process (if needed) and return the ACP session id: resumed with session/load when the log has one, else created. */
  private ensure(): Promise<string> {
    if (this.proc && this.starting) return this.starting;
    this.spawnProc();
    this.starting = (async () => {
      const init = await this.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
      if (this.acpId && init?.agentCapabilities?.loadSession) {
        this.replaying = true;
        try {
          this.readOptions(await this.call("session/load", { sessionId: this.acpId, cwd: this.cwd, mcpServers: [] }));
          return this.acpId;
        } catch (e) {
          if (this.o.requireResume) throw new Error("Copilot không nối lại được phiên Terminal. " + (e as Error).message);
          this.emit({ t: "error", message: `Không nối lại được phiên cũ (${(e as Error).message}); đã tạo phiên mới, ngữ cảnh trước đó không còn trong agent.` });
        } finally {
          this.replaying = false;
        }
      } else if (this.acpId) {
        if (this.o.requireResume) throw new Error("Copilot không hỗ trợ nối lại phiên Terminal.");
        this.emit({ t: "error", message: `${this.cfg.label} không hỗ trợ nối lại phiên; đã tạo phiên mới, ngữ cảnh trước đó không còn trong agent.` });
      }
      const n = await this.call("session/new", { cwd: this.cwd, mcpServers: [] });
      this.readOptions(n);
      const sid = String(n.sessionId);
      let model = String(n.models?.currentModelId ?? "");
      if (this.o.model) {
        const wantModel = this.o.model === "fusion" ? "auto" : this.o.model;
        await this.applySettings(sid, { model: wantModel, effort: this.o.effort ?? undefined });
        model = this.options.current.model;
      }
      let mode = String(n.modes?.currentModeId ?? "");
      const want = this.o.mode && this.o.mode !== "default" ? this.o.mode : null;
      const hit = want && (n.modes?.availableModes ?? []).find((x: any) => x.id === want || String(x.id).endsWith(`#${want}`));
      if (hit) {
        try {
          await this.call("session/set_mode", { sessionId: sid, modeId: hit.id });
          mode = hit.id;
        } catch {
          // keep the agent's default mode
        }
      }
      this.acpId = sid;
      this.emit({ t: "init", sessionId: sid, model, permissionMode: mode });
      return sid;
    })();
    this.starting.catch(() => {});
    return this.starting;
  }

  private async applySettings(sid: string, settings: TurnSettings): Promise<void> {
    if (settings.model !== this.options.current.model) {
      if (this.modelConfigId) {
        const response = await this.call("session/set_config_option", { sessionId: sid, configId: this.modelConfigId, value: settings.model });
        this.readOptions(response);
      } else {
        await this.call("session/set_model", { sessionId: sid, modelId: settings.model });
        this.options.current = { model: settings.model };
      }
    }
    if (settings.effort && settings.effort !== this.options.current.effort) {
      const model = this.options.models.find(m => m.id === settings.model);
      if (!this.effortConfigId || !model?.efforts.includes(settings.effort)) throw new Error("Copilot không hỗ trợ effort này cho model đã chọn.");
      const result = await this.call("session/set_config_option", { sessionId: sid, configId: this.effortConfigId, value: settings.effort });
      this.readOptions(result);
    }
    this.emit({ t: "turn_settings", settings: { model: this.options.current.model, effort: this.options.current.effort } });
  }

  send(text: string, _paths?: readonly string[], settings?: TurnSettings): void {
    this.emit({ t: "user", text });
    this.setState("working");
    // Turns run one after another; a failed start ends this turn with an error instead of hanging.
    this.turn = this.turn.then(async () => {
      try {
        const sid = await this.ensure();
        if (settings) {
          await this.applySettings(sid, settings);
        }
        this.inTurn = true;
        const r = await this.call("session/prompt", { sessionId: sid, prompt: [{ type: "text", text }] });
        const result = this.flush();
        this.inTurn = false;
        this.emit({ t: "turn_end", usage: dialogTokens("copilot",r?.usage), ok: r?.stopReason === "end_turn", costUsd: null, result: result || String(r?.stopReason ?? "") });
      } catch (e) {
        this.inTurn = false;
        this.flush();
        this.emit({ t: "error", message: (e as Error).message });
        this.emit({ t: "turn_end", ok: false, costUsd: null, result: "" });
      }
      this.pending.clear();
      if (this.proc) this.setState("idle");
    });
  }

  answer(reqId: string, allow: boolean, _message?: string): boolean {
    const p = this.pending.get(reqId);
    if (!this.proc || !p) return false;
    const optionId = pickOption(p.options, allow);
    this.write({ id: p.rpcId, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
    if (p.key) {
      if (allow && optionId) this.allowedCommands.add(p.key);
      else this.allowedCommands.delete(p.key);
    }
    this.pending.delete(reqId);
    this.emit({ t: "permission_done", reqId, allow });
    this.setState("working");
    return true;
  }

  interrupt(): boolean {
    if (!this.proc || !this.inTurn || !this.acpId) return false;
    // Per ACP, a cancelled turn must answer every open permission request with "cancelled".
    for (const [reqId, p] of this.pending) {
      this.write({ id: p.rpcId, result: { outcome: { outcome: "cancelled" } } });
      this.emit({ t: "permission_done", reqId, allow: false });
    }
    this.pending.clear();
    this.write({ method: "session/cancel", params: { sessionId: this.acpId } });
    return true;
  }

  close(): void {
    this.setState("closed");
    const p = this.proc;
    this.proc = null;
    this.starting = null;
    for (const c of this.calls.values()) c.fail(new Error(`${this.cfg.label} đã dừng`));
    this.calls.clear();
    p?.kill("SIGTERM");
  }
}

export const acpDriver = (cfg: AcpConfig) => (o: DriverOpts): Driver => new AcpSession(o, cfg);
