/** Driver hộp thoại cho Codex: chạy `codex app-server` (JSON-RPC, mỗi dòng một JSON) và dịch về ChatEvent.
 *  `translateCodex` là hàm thuần; `CodexSession` giữ tiến trình, handshake, duyệt quyền và nhật ký. */
import { dialogTokens } from "../usage.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { agentPath, resolveBin } from "../agents.ts";
import { chatDir, commandKey, readChatLog, type ChatEvent, type ChatState, type Stamped } from "../chat.ts";
import type { DialogModel, DialogOptions, TurnSettings } from "../dialogModels.ts";
import type { Driver, DriverOpts } from "../drivers.ts";

const isRec = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const jsonText = (v: unknown): string => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** Server → client requests that Baton turns into the Allow/Deny button. */
const APPROVALS = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"];

/** The tool a thread item stands for, or null for items that are not tool calls. */
function toolOf(item: Record<string, any>): { name: string; input: unknown } | null {
  switch (item.type) {
    case "commandExecution":
      return { name: "Bash", input: { command: str(item.command), cwd: str(item.cwd) } };
    case "fileChange":
      return { name: "Edit", input: { changes: Array.isArray(item.changes) ? item.changes : [] } };
    case "mcpToolCall":
      return { name: `mcp__${str(item.server)}__${str(item.tool)}`, input: item.arguments ?? {} };
    case "dynamicToolCall":
      return { name: str(item.tool) || "tool", input: item.arguments ?? {} };
    case "webSearch":
      return { name: "WebSearch", input: { query: str(item.query) } };
    default:
      return null;
  }
}

function toolResult(item: Record<string, any>): ChatEvent {
  const status = str(item.status);
  const bad = status === "declined" || status === "failed" || (typeof item.exitCode === "number" && item.exitCode !== 0) || (item.type === "mcpToolCall" && item.error != null);
  let output = "";
  if (item.type === "commandExecution") output = str(item.aggregatedOutput);
  else if (item.type === "mcpToolCall") output = jsonText(item.error ?? item.result);
  else if (item.type === "dynamicToolCall") output = jsonText(item.contentItems);
  if (!output && status === "declined") output = "Huy từ chối.";
  return { t: "tool_result", id: str(item.id), output, isError: bad };
}

/** `thread/start` or `thread/resume` response → init event. */
export function codexInit(res: unknown): ChatEvent[] {
  if (!isRec(res) || !isRec(res.thread)) return [];
  return [{ t: "init", sessionId: str(res.thread.id), model: str(res.model ?? res.thread.model), permissionMode: str(res.approvalPolicy) }];
}

/** One JSON-RPC notification or server request from `codex app-server` → canonical events. Unknown messages give []. */
export function translateCodex(m: unknown): ChatEvent[] {
  if (!isRec(m) || typeof m.method !== "string" || !isRec(m.params)) return [];
  const p = m.params;
  const item = isRec(p.item) ? p.item : null;
  switch (m.method) {
    case "thread/tokenUsage/updated": {
      const usage = dialogTokens("codex", p.tokenUsage?.total);
      return usage ? [{t:"usage", usage}] : [];
    }
    case "item/agentMessage/delta":
      return typeof p.delta === "string" && p.delta ? [{ t: "text_delta", text: p.delta }] : [];
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta":
      return [{ t: "thinking_delta", text: str(p.delta) }];
    case "item/started": {
      const tool = item && toolOf(item);
      return item && tool ? [{ t: "tool_use", id: str(item.id), name: tool.name, input: tool.input }] : [];
    }
    case "item/completed": {
      if (!item) return [];
      if (item.type === "agentMessage") return str(item.text) ? [{ t: "text", text: str(item.text) }] : [];
      if (item.type === "reasoning") return [{ t: "thinking" }];
      return toolOf(item) ? [toolResult(item)] : [];
    }
    case "item/commandExecution/requestApproval":
      return [{ t: "permission", reqId: String(m.id), tool: "Bash", input: { command: str(p.command), cwd: str(p.cwd) }, toolUseId: str(p.itemId) || null }];
    case "item/fileChange/requestApproval":
      return [{ t: "permission", reqId: String(m.id), tool: "Edit", input: { reason: p.reason ?? null, grantRoot: p.grantRoot ?? null }, toolUseId: str(p.itemId) || null }];
    case "item/permissions/requestApproval":
      return [{ t: "permission", reqId: String(m.id), tool: "Permissions", input: { permissions: p.permissions ?? {}, reason: p.reason ?? null }, toolUseId: str(p.itemId) || null }];
    case "error":
      return isRec(p.error) && p.willRetry !== true ? [{ t: "error", message: str(p.error.message) || "codex error" }] : [];
    case "turn/completed": {
      const turn = isRec(p.turn) ? p.turn : {};
      const items: unknown[] = Array.isArray(turn.items) ? turn.items : [];
      const last = [...items].reverse().find((i) => isRec(i) && i.type === "agentMessage");
      const status = str(turn.status);
      const failure = isRec(turn.error) ? str(turn.error.message) : "";
      return [{ t: "turn_end", ok: status === "completed", costUsd: null, result: status === "completed" ? str(isRec(last) ? last.text : "") : failure || status }];
    }
    default:
      return [];
  }
}

export const codexArgv = (extra: string[] = []): string[] => ["app-server", ...extra];

/** Ask before anything that is not a known-safe read, unless the caller picks another valid policy. */
export const codexApprovalPolicy = (mode?: string | null): string => (mode === "on-request" || mode === "never" || mode === "untrusted" ? mode : "untrusted");

/** "auto": an automatic reviewer answers approvals, like `--approve-for-me` on the terminal. */
export const codexModeSettings = (mode?: string | null): { approvalPolicy: string; approvalsReviewer?: string } =>
  mode === "auto" ? { approvalPolicy: "on-request", approvalsReviewer: "auto_review" } : { approvalPolicy: codexApprovalPolicy(mode) };

/** The reply to an approval request, per request kind. */
export function codexApprovalResponse(method: string, params: Record<string, any>, allow: boolean): unknown {
  if (method === "item/permissions/requestApproval") return allow ? { permissions: params.permissions ?? {}, scope: "session" } : { permissions: {} };
  const offered = params.availableDecisions;
  if (!allow) return { decision: Array.isArray(offered) && !offered.includes("decline") && offered.includes("cancel") ? "cancel" : "decline" };
  // Never persist an exec-policy amendment when the CLI only offers one-shot approval.
  return { decision: !Array.isArray(offered) || offered.includes("acceptForSession") ? "acceptForSession" : "accept" };
}

const logFile = (id: string): string => path.join(chatDir(), `${id}.jsonl`);

export class CodexSession implements Driver {
  readonly id: string;
  readonly cwd: string;
  readonly agent = "codex";
  state: ChatState = "idle";
  events: Stamped[] = [];
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextRpc = 1;
  private calls = new Map<number, (m: Record<string, any>) => void>();
  private listeners = new Set<(e: Stamped) => void>();
  private allowedCommands = new Set<string>();
  private pending = new Map<string, { key: string | null; rpcId: unknown; method: string; params: Record<string, any> }>();
  private connected: Promise<void> | null = null;
  private catalog: Promise<DialogOptions> | null = null;
  private ready: Promise<string> | null = null;
  private threadId: string | null = null;
  private turnId: string | null = null;
  private o: DriverOpts;
  private env: NodeJS.ProcessEnv;

  constructor(o: DriverOpts) {
    this.o = o;
    this.id = o.id;
    this.cwd = o.cwd;
    this.events = readChatLog(o.id);
    const init = [...this.events].reverse().find((e) => e.t === "init" && e.seq > (o.nativeAfter ?? 0));
    this.threadId = init && init.t === "init" && init.sessionId ? init.sessionId : null;
    this.env = { ...process.env, PATH: agentPath(), ...o.env };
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

  backlog(since = 0): Stamped[] {
    return this.events.filter((e) => e.seq > since && e.t !== "text_delta" && e.t !== "thinking_delta");
  }

  private write(o: unknown): void {
    this.proc?.stdin.write(JSON.stringify(o) + "\n");
  }

  private call(method: string, params: unknown): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
      const id = this.nextRpc++;
      this.calls.set(id, (m) => (m.error ? reject(new Error(str(m.error.message) || `${method} failed`)) : resolve(isRec(m.result) ? m.result : {})));
      this.write({ id, method, params });
    });
  }

  private onMessage(m: unknown): void {
    if (!isRec(m)) return;
    if (m.method === undefined && m.id !== undefined) {
      this.calls.get(Number(m.id))?.(m);
      this.calls.delete(Number(m.id));
      return;
    }
    if (typeof m.method !== "string") return;
    if (m.method === "turn/started" && isRec(m.params) && isRec(m.params.turn)) this.turnId = str(m.params.turn.id) || null;
    if (m.id !== undefined && !APPROVALS.includes(m.method)) {
      // Other requests that wait for a human (user input, MCP forms) are declined so the turn never hangs.
      const reply = m.method === "mcpServer/elicitation/request" ? { result: { action: "decline" } } : m.method === "item/tool/requestUserInput" ? { result: { answers: {} } } : { error: { code: -32601, message: `Baton does not handle ${m.method}` } };
      this.write({ id: m.id, ...reply });
      return;
    }
    for (const e of translateCodex(m)) {
      if (e.t === "permission") {
        const params = m.params as Record<string, any>;
        // A one-shot exec may be repeated, never an exec-policy change, network or stdin grant.
        const key = e.tool === "Bash" && params.kind === "command" && params.cwd &&
          !params.approvalId && !params.networkApprovalContext && Array.isArray(params.availableDecisions) &&
          params.availableDecisions.includes("accept") && !params.availableDecisions.includes("acceptForSession")
          ? commandKey(e.input, [params.threadId, params.environmentId, params.reason, params.availableDecisions])
          : null;
        if (key && this.allowedCommands.has(key)) {
          this.write({ id: m.id, result: codexApprovalResponse(m.method, params, true) });
          continue;
        }
        this.pending.set(e.reqId, { key, rpcId: m.id, method: m.method, params });
        if (e.tool === "Edit") {
          const use = [...this.events].reverse().find((x) => x.t === "tool_use" && x.id === e.toolUseId);
          if (use && use.t === "tool_use") e.input = { ...(e.input as object), ...(use.input as object) };
        }
      }
      if (e.t === "turn_end") this.dropPending();
      this.emit(e);
      if (e.t === "permission") this.setState("waiting");
      else if (e.t === "turn_end") {
        this.turnId = null;
        this.setState("idle");
      }
    }
  }

  /** A turn that ends (interrupt, failure) leaves its approval requests unanswerable. */
  private dropPending(): void {
    for (const reqId of this.pending.keys()) this.emit({ t: "permission_done", reqId, allow: false });
    this.pending.clear();
  }

  private connect(): Promise<void> {
    if (this.connected && this.proc) return this.connected;
    const bin = this.o.bin ?? resolveBin("codex") ?? "codex";
    const p = spawn(bin, codexArgv(this.o.args), { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "pipe"] });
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
        this.onMessage(msg);
      }
    });
    let err = "";
    p.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-2000)));
    p.on("error", (e) => this.emit({ t: "error", message: e.message }));
    p.on("close", (code) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.ready = null;
      this.connected = null;
      this.catalog = null;
      this.turnId = null;
      this.pending.clear();
      for (const f of this.calls.values()) f({ error: { message: "codex exited" } });
      this.calls.clear();
      if (code !== 0 && code !== null && this.state !== "closed") this.emit({ t: "error", message: err.trim() || `codex exited with ${code}` });
      this.setState("closed");
    });
    this.connected = this.call("initialize", { clientInfo: { name: "baton", title: "Baton", version: "0" } })
      .then(() => this.write({ method: "initialized" }));
    this.connected.catch(() => p.kill("SIGTERM"));
    return this.connected;
  }

  dialogOptions(): Promise<DialogOptions> {
    if (this.catalog) return this.catalog;
    this.catalog = this.connect().then(async () => {
      const models: DialogModel[] = [];
      let current: TurnSettings = { model: this.o.model ?? "" };
      let cursor: string | null = null;
      do {
        const page = await this.call("model/list", { cursor });
        for (const m of page.data ?? []) {
          if (m.hidden || !m.model) continue;
          models.push({ id: m.model, label: m.displayName || m.model, defaultEffort: m.defaultReasoningEffort,
            efforts: (m.supportedReasoningEfforts ?? []).map((e: { reasoningEffort: string }) => e.reasoningEffort) });
          if (!this.o.model && m.isDefault) current = { model: m.model, effort: m.defaultReasoningEffort };
        }
        cursor = page.nextCursor;
      } while (cursor);
      const { config } = await this.call("config/read", { cwd: this.cwd, includeLayers: false });
      current = { model: this.o.model || config?.model || current.model,
        effort: this.o.effort ?? config?.model_reasoning_effort ?? models.find(m => m.id === (this.o.model || config?.model || current.model))?.defaultEffort };
      // A tab opened only to read the menu should not keep an idle app-server process.
      if (!this.ready && this.proc) {
        this.proc.kill();
        this.proc = null;
        this.connected = null;
      }
      return { models, current };
    }).catch(error => { this.catalog = null; throw error; });
    return this.catalog;
  }

  private ensure(): Promise<string> {
    if (this.ready && this.proc) return this.ready;
    const connected = this.connect();
    const p = this.proc!;
    const settings = { cwd: this.cwd, ...codexModeSettings(this.o.mode), sandbox: "workspace-write", ...(this.o.model ? { model: this.o.model } : {}) };
    const ready = (async () => {
      await connected;
      // Once a thread exists on disk a restart resumes it.
      const res = this.threadId ? await this.call("thread/resume", { threadId: this.threadId, ...settings }) : await this.call("thread/start", settings);
      const id = str(isRec(res.thread) ? res.thread.id : "");
      if (!id) throw new Error("codex returned no thread id");
      if (id !== this.threadId) for (const e of codexInit(res)) this.emit(e);
      this.threadId = id;
      return id;
    })();
    this.ready = ready;
    ready.catch(() => {
      if (this.proc === p) {
        // Detach first so the close handler leaves the state to the caller's error path.
        this.proc = null;
        this.ready = null;
        this.connected = null;
        this.catalog = null;
        p.kill("SIGTERM");
      }
    });
    return ready;
  }

  send(text: string, imagePaths: readonly string[] = [], settings?: TurnSettings): void {
    const ready = this.ensure();
    this.emit({ t: "user", text });
    this.setState("working");
    const input = [
      { type: "text", text, text_elements: [] },
      ...imagePaths.map(path => ({ type: "localImage", path })),
    ];
    const turnSettings = settings ?? (this.o.effort ? { effort: this.o.effort } : undefined);
    ready
      .then((threadId) => this.call("turn/start", { threadId, input, ...turnSettings }))
      .then((r) => {
        if (settings) this.emit({ t: "turn_settings", settings });
        if (isRec(r.turn) && !this.turnId) this.turnId = str(r.turn.id) || null;
      })
      .catch((e: Error) => {
        if (this.state === "working") {
          this.emit({ t: "error", message: e.message });
          this.setState("idle");
        }
      });
  }

  answer(reqId: string, allow: boolean, _message?: string): boolean {
    const req = this.pending.get(reqId);
    if (!this.proc || !req) return false;
    this.write({ id: req.rpcId, result: codexApprovalResponse(req.method, req.params, allow) });
    if (req.key) {
      if (allow) this.allowedCommands.add(req.key);
      else this.allowedCommands.delete(req.key);
    }
    this.pending.delete(reqId);
    this.emit({ t: "permission_done", reqId, allow });
    if (this.pending.size === 0) this.setState("working");
    return true;
  }

  interrupt(): boolean {
    if (!this.proc || !this.threadId || !this.turnId) return false;
    this.call("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
    return true;
  }

  close(): void {
    this.setState("closed");
    this.proc?.kill("SIGTERM");
    this.proc = null;
    this.ready = null;
    this.connected = null;
    this.catalog = null;
    for (const f of this.calls.values()) f({ error: { message: "codex exited" } });
    this.calls.clear();
  }
}
