// Every terminal Baton shows lives in one tmux server. The core keeps no pty of its own: it spawns,
// reads and types through tmux, so a restart of the core never cuts an agent off.
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentPath, resolveBin } from "./agents.ts";
import { stripAnsi } from "./screen.ts";
import { batonHome } from "./paths.ts";

/** Same socket and name prefix as the old MulmoTerminal backend, so running sessions carry over. */
export const SOCKET = process.env.BATON_TMUX_SOCKET ?? "mulmoterminal";
export const PREFIX = "mt-";
const TIMEOUT_MS = 4000;
// Local output only. Never type undo notices into a CLI or start a new turn.
const terminalNotices = new Map<string, string>();
const noticeWatchers = new Map<string, Set<() => void>>();
export function setTerminalNotice(id: string, text?: string) {
  if (terminalNotices.get(id) === text) return;
  if (text) terminalNotices.set(id, text);
  else terminalNotices.delete(id);
  // An idle CLI produces no tmux output. Wake each attached stream through
  // the same capture queue as a pane update, respecting pause and drain.
  for (const changed of noticeWatchers.get(id) ?? []) changed();
}
export function withNotice(id: string, screen: string) {
  const note = terminalNotices.get(id);
  return note ? screen.trimEnd() + "\n" + note + "\n" : screen;
}
export const CACHE_TTL_MS = 1000;

const CONF = `set -g status off
set -g escape-time 0
set -g history-limit 20000
set -g window-size latest
set -g destroy-unattached off
set -g mouse on
set -g prefix None
`;

function confFile(): string {
  const file = path.join(batonHome(), "tmux.conf");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, CONF);
  return file;
}

function tmuxEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: agentPath() };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return env;
}

function tmuxBin(): string {
  return resolveBin("tmux", agentPath()) ?? "tmux";
}

export interface TmuxResult {
  ok: boolean;
  out: string;
  noServer?: boolean;
}

export function tmux(args: string[]): TmuxResult {
  const r = spawnSync(tmuxBin(), ["-L", SOCKET, ...args], { encoding: "utf8", timeout: TIMEOUT_MS, env: tmuxEnv() });
  const noServer = r.status === 1 && /^(?:no server running on .+|error connecting to .+ \(No such file or directory\))$/.test(r.stderr?.trim() ?? "");
  return { ok: r.status === 0, out: r.stdout ?? "", ...(noServer ? { noServer } : {}) };
}

export const sessionName = (id: string): string => `${PREFIX}${id}`;
/** `=` makes tmux match the name exactly instead of by prefix. */
const sessionTarget = (id: string): string => `=${sessionName(id)}`;
const paneTarget = (id: string): string => `${sessionTarget(id)}:`;

export interface TmuxSession {
  id: string;
  cwd: string | null;
  agent: string | null;
  activity_sec: number;
  attached: boolean;
  /** the login key (`claude:acc-c`) of a login pane; null for an agent session */
  login: string | null;
  /** the pane's command has exited (login panes are kept on screen after that) */
  dead: boolean;
  relogin: boolean;
  loginScope: string | null;
  exitStatus: number | null;
}

const FORMAT = "#{session_name}\t#{pane_current_path}\t#{session_activity}\t#{session_attached}\t#{@baton_agent}\t#{@baton_login}\t#{pane_dead}\t#{@baton_login_exit}\t#{@baton_relogin}\t#{@baton_login_scope}";

let listCache: { at: number; rows: TmuxSession[] } | null = null;
const captureCache = new Map<string, { at: number; out: string }>();
const agentCache = new Map<string, string | null>();

export function clearCache(): void {
  listCache = null;
  captureCache.clear();
  agentCache.clear();
}

function invalidateSession(id: string): void {
  listCache = null;
  const prefix = `${id}\0`;
  for (const key of captureCache.keys()) {
    if (key.startsWith(prefix)) captureCache.delete(key);
  }
}

/** Agent sessions only: a login pane is not work and shows in no list. */
export const listSessions = (fresh = false): TmuxSession[] => allPanes(fresh).filter((s) => s.login === null);

/** Login panes (`POST /api/accounts/:agent/:id/login`). */
export const loginPanes = (): TmuxSession[] => allPanes().filter((s) => s.login !== null);

function allPanes(fresh = false): TmuxSession[] {
  const now = Date.now();
  if (!fresh && listCache && now - listCache.at < CACHE_TTL_MS) {
    return listCache.rows.map((s) => ({ ...s }));
  }
  const r = tmux(["list-panes", "-a", "-F", FORMAT]);
  if (!r.ok) {
    listCache = { at: now, rows: [] };
    agentCache.clear();
    return [];
  }
  const seen = new Map<string, TmuxSession>();
  const liveIds = new Set<string>();
  for (const line of r.out.split("\n")) {
    const [name, cwd, activity, attached, optAgent, optLogin, dead, status, relogin, scope] = line.split("\t");
    if (!name?.startsWith(PREFIX) || seen.has(name)) continue;
    const id = name.slice(PREFIX.length);
    liveIds.add(id);
    let agent: string | null;
    if (optLogin) {
      agent = null;
    } else if (optAgent) {
      agent = optAgent;
      agentCache.set(id, agent);
    } else if (agentCache.has(id)) {
      agent = agentCache.get(id) ?? null;
    } else {
      agent = sessionAgent(id);
      agentCache.set(id, agent);
    }
    seen.set(name, { id, cwd: cwd || null, agent, activity_sec: Number(activity) || 0, attached: Number(attached) > 0, login: optLogin || null, dead: dead === "1", relogin: relogin === "1", loginScope: scope || null, exitStatus: status && /^\d+$/.test(status) ? Number(status) : null });
  }
  for (const id of agentCache.keys()) {
    if (!liveIds.has(id)) agentCache.delete(id);
  }
  const rows = [...seen.values()];
  listCache = { at: now, rows };
  return rows.map((s) => ({ ...s }));
}

/** The agent recorded on the session when it was spawned (old backend and core use the same name). */
export function sessionAgent(id: string): string | null {
  const r = tmux(["show-environment", "-t", sessionTarget(id), "MULMOTERMINAL_SESSION_AGENT"]);
  const m = /^MULMOTERMINAL_SESSION_AGENT=(.+)$/m.exec(r.out);
  return m ? m[1].trim() : null;
}

export const hasSession = (id: string): boolean => tmux(["has-session", "-t", sessionTarget(id)]).ok;

/** Read through the cache when deciding which process owns a dialog. */
export const runningPane = (id: string): boolean => tmux(["display-message", "-p", "-t", paneTarget(id), "#{pane_dead}"]).out.trim() === "0";

function normalizeHistory(history?: number): number {
  return typeof history === "number" && Number.isFinite(history) && history > 0 ? Math.floor(history) : 0;
}

function captureKey(id: string, ansi: boolean, history: number): string {
  return `${id}\0${ansi ? 1 : 0}\0${history}`;
}

function cacheCapture(key: string, out: string, now: number): void {
  if (captureCache.size >= 128) {
    for (const [k, v] of captureCache) {
      if (now - v.at >= CACHE_TTL_MS) captureCache.delete(k);
    }
    if (captureCache.size >= 128) {
      const oldest = captureCache.keys().next().value;
      if (oldest !== undefined) captureCache.delete(oldest);
    }
  }
  captureCache.set(key, { at: now, out });
}

/** A colour capture also answers a plain-screen request within the same cache TTL. */
function cachedCapture(id:string, ansi:boolean, history:number, now:number, maxAge:number):string|undefined {
  const cached=captureCache.get(captureKey(id,ansi,history));
  if (cached && now-cached.at<maxAge) return cached.out;
  if (!ansi) {
    const colored=captureCache.get(captureKey(id,true,history));
    if (colored && now-colored.at<maxAge) return stripAnsi(colored.out);
  }
  return undefined;
}

/** The visible screen (plus `history` lines above it); `ansi` keeps colour escapes. */
export function capture(id: string, opts: { ansi?: boolean; history?: number; maxAgeMs?: number } = {}): string | null {
  const ansi = Boolean(opts.ansi);
  const history = normalizeHistory(opts.history);
  const maxAge = typeof opts.maxAgeMs === "number" && opts.maxAgeMs >= 0 ? opts.maxAgeMs : CACHE_TTL_MS;
  const key = captureKey(id, ansi, history);
  const now = Date.now();
  const cached = cachedCapture(id,ansi,history,now,maxAge);
  if (cached !== undefined) return cached;
  const args = ["capture-pane", "-p", "-J", "-t", paneTarget(id)];
  if (ansi) args.push("-e");
  if (history > 0) args.push("-S", `-${history}`);
  const r = tmux(args);
  if (!r.ok) return null;
  cacheCapture(key, r.out, now);
  return r.out;
}

/** Capture multiple panes in one tmux invocation, reusing and populating the 1s capture cache. */
export function captureMany(ids: string[], opts: { ansi?: boolean; history?: number; maxAgeMs?: number } = {}): Map<string, string> {
  const ansi = Boolean(opts.ansi);
  const history = normalizeHistory(opts.history);
  const now = Date.now();
  const out = new Map<string, string>();
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const cached = cachedCapture(id,ansi,history,now,opts.maxAgeMs ?? CACHE_TTL_MS);
    if (cached !== undefined) out.set(id,cached);
    else missing.push(id);
  }
  if (missing.length === 0) return out;
  if (missing.length === 1) {
    const v = capture(missing[0], opts);
    if (v !== null) out.set(missing[0], v);
    return out;
  }
  const sep = `___BATON_CAP_${randomUUID()}___:`;
  const args: string[] = [];
  for (let i = 0; i < missing.length; i++) {
    const id = missing[i];
    if (i > 0) args.push(";");
    args.push("display-message", "-p", `${sep}${id}`, ";", "capture-pane", "-p", "-J", "-t", paneTarget(id));
    if (ansi) args.push("-e");
    if (history > 0) args.push("-S", `-${history}`);
  }
  const r = tmux(args);
  if (r.ok) {
    const parts = r.out.split(sep).slice(1);
    if (parts.length === missing.length) {
      const doneAt = Date.now();
      for (const part of parts) {
        const nl = part.indexOf("\n");
        if (nl === -1) continue;
        const id = part.slice(0, nl);
        const body = part.slice(nl + 1);
        cacheCapture(captureKey(id, ansi, history), body, doneAt);
        out.set(id, body);
      }
      return out;
    }
  }
  for (const id of missing) {
    const v = capture(id, opts);
    if (v !== null) out.set(id, v);
  }
  return out;
}

/** Byte-exact input, as if typed: bracketed-paste markers and \r included. */
export function sendLiteral(id: string, chunk: string): boolean {
  if (chunk === "") return false;
  const ok = tmux(["send-keys", "-t", paneTarget(id), "-l", "--", chunk]).ok;
  invalidateSession(id);
  return ok;
}

export function killSession(id: string): boolean {
  const ok = tmux(["kill-session", "-t", sessionTarget(id)]).ok;
  invalidateSession(id);
  agentCache.delete(id);
  return ok;
}

// When an agent exits, tmux would take its screen along. Its pane is kept instead (remain-on-exit) and
// a pane-died hook saves the last screen under BATON_HOME/ended/<id>.{screen,ansi}, then writes
// <id>.json {at_ms, exitStatus, height} and lets the tmux session go. The json comes last, so once it
// exists the screen files are complete.
export const endedDir = (): string => path.join(batonHome(), "ended");
const SNAPSHOT_LINES = 2000;
const ID_OK = /^[0-9a-f-]{8,64}$/i;
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
let scriptWritten: string | null = null;

function paneDiedScript(): string {
  const file = path.join(batonHome(), "pane-died.sh");
  if (scriptWritten === file && existsSync(file)) return file;
  const body = `#!/bin/sh
# Written by Baton core (tmux.ts): keep the last screen of an agent that exited, then end its tmux session.
name="$1"; status="$2"; height="$3"
id="\${name#${PREFIX}}"
case "$id" in ""|*[!0-9a-fA-F-]*) exit 0;; esac
case "$status" in ""|*[!0-9]*) status=null;; esac
case "$height" in ""|*[!0-9]*) height=50;; esac
umask 077
T=${shq(tmuxBin())}
S=${shq(SOCKET)}
dir=${shq(endedDir())}
mkdir -p "$dir"
"$T" -L "$S" capture-pane -p -J -S -${SNAPSHOT_LINES} -t "=$name:" > "$dir/$id.screen.tmp" && mv -f "$dir/$id.screen.tmp" "$dir/$id.screen"
"$T" -L "$S" capture-pane -p -J -e -S -${SNAPSHOT_LINES} -t "=$name:" > "$dir/$id.ansi.tmp" && mv -f "$dir/$id.ansi.tmp" "$dir/$id.ansi"
printf '{"at_ms":%s000,"exitStatus":%s,"height":%s}\\n' "$(date +%s)" "$status" "$height" > "$dir/$id.json.tmp" && mv -f "$dir/$id.json.tmp" "$dir/$id.json"
"$T" -L "$S" kill-session -t "=$name"
`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body, { mode: 0o700 });
  chmodSync(file, 0o700);
  scriptWritten = file;
  return file;
}

/** tmux commands (to append after `;`) that keep the pane on exit and save its screen. */
function snapshotArgs(id: string): string[] {
  const hook = `run-shell -b -t ${paneTarget(id)} "sh ${shq(paneDiedScript())} ${shq(sessionName(id))} '#{pane_dead_status}' '#{pane_height}'"`;
  return ["set-option", "-w", "-t", paneTarget(id), "remain-on-exit", "on", ";", "set-hook", "-t", paneTarget(id), "pane-died", hook];
}

const armed = new Set<string>();

/** Arm sessions that were started before the hook existed (or by another core). Changes options
 *  only: the agents keep running. Each id is tried once per process. */
export function armSnapshots(ids: string[]): void {
  const todo = ids.filter((id) => ID_OK.test(id) && !armed.has(id));
  if (todo.length === 0) return;
  const args: string[] = [];
  for (const id of todo) {
    armed.add(id);
    if (args.length > 0) args.push(";");
    args.push(...snapshotArgs(id));
  }
  tmux(args);
}

/** Save the screen and end the session now, the same way the hook does (used by close). */
export function snapshotAndKill(id: string): boolean {
  if (!ID_OK.test(id)) return false;
  const login = tmux(["display-message", "-p", "-t", paneTarget(id), "#{@baton_login}"]);
  if (!login.ok) return false;
  // A login terminal may contain a device code or OAuth URL. Close it without saving scrollback.
  if (login.out.trim()) return killSession(id);
  spawnSync("sh", [paneDiedScript(), sessionName(id), "", ""], { timeout: TIMEOUT_MS * 2, env: tmuxEnv() });
  invalidateSession(id);
  agentCache.delete(id);
  return !hasSession(id);
}

export interface EndedSignal {
  at_ms: number | null;
  exitStatus: number | null;
  height: number;
}

/** What the pane-died hook wrote for this session, or null when it never ran. */
export function endedSignal(id: string): EndedSignal | null {
  if (!ID_OK.test(id)) return null;
  try {
    const j = JSON.parse(readFileSync(path.join(endedDir(), `${id}.json`), "utf8")) as Record<string, unknown>;
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return { at_ms: num(j.at_ms), exitStatus: num(j.exitStatus), height: num(j.height) ?? 50 };
  } catch {
    return null;
  }
}

/** Forget an old exit signal (the session runs again); the saved screen stays until overwritten. */
export function clearEndedSignal(id: string): void {
  if (ID_OK.test(id)) rmSync(path.join(endedDir(), `${id}.json`), { force: true });
}

/** Mtime of the saved screen, or null when there is none. */
export function endedScreenMtime(id: string): number | null {
  if (!ID_OK.test(id)) return null;
  try {
    return statSync(path.join(endedDir(), `${id}.screen`)).mtimeMs;
  } catch {
    return null;
  }
}

/** The last screen of an agent that exited (visible height plus `history` lines), or null. */
export function endedScreen(id: string, opts: { ansi?: boolean; history?: number } = {}): string | null {
  if (!ID_OK.test(id)) return null;
  let text: string;
  try {
    text = readFileSync(path.join(endedDir(), `${id}.${opts.ansi ? "ansi" : "screen"}`), "utf8");
  } catch {
    return null;
  }
  const height = endedSignal(id)?.height ?? 50;
  const lines = text.replace(/\n$/, "").split("\n");
  return lines.slice(-(height + normalizeHistory(opts.history))).join("\n");
}

export interface SpawnSpec {
  id: string;
  cwd: string;
  argv: string[];
  env: Record<string, string>;
  /** a login pane: its login key; the pane stays on screen after the command exits */
  login?: string;
  relogin?: boolean;
  loginScope?: string;
}

export function spawnSession(spec: SpawnSpec): boolean {
  const envArgs = Object.entries(spec.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  // tmux can leave pane_dead_status empty even after a successful interactive command.
  // Keep the CLI attached to the tty and record only its exit code before the pane dies.
  const argv = spec.relogin
    ? ["/bin/sh", "-c", '"$@"; result=$?; tmux set-option -p -t "$TMUX_PANE" @baton_login_exit "$result"; exit "$result"', "baton-login", ...spec.argv]
    : spec.argv;
  const args = ["-f", confFile(), "-u", "new-session", "-d", "-s", sessionName(spec.id), "-x", "200", "-y", "50", "-c", spec.cwd, ...envArgs, "--", ...argv];
  // Set in the same call, before the command can exit: a failed login keeps its last screen.
  if (spec.login) args.push(";", "set-option", "-w", "-t", paneTarget(spec.id), "remain-on-exit", "on", ";", "set-option", "-t", sessionName(spec.id), "@baton_login", spec.login);
  else args.push(";", ...snapshotArgs(spec.id));
  if (spec.loginScope) args.push(";", "set-option", "-p", "-t", paneTarget(spec.id), "@baton_login_scope", spec.loginScope);
  if (spec.relogin) args.push(";", "set-option", "-p", "-t", paneTarget(spec.id), "@baton_relogin", "1");
  // The server exits with its last session. A new-session that reaches it on the way out fails with
  // "server exited unexpectedly"; one more try finds it gone and starts a fresh one.
  if (!tmux(args).ok && !tmux(args).ok) return false;
  const batch: string[] = [];
  const agent = spec.env.MULMOTERMINAL_SESSION_AGENT;
  if (agent) batch.push("set-option", "-t", sessionName(spec.id), "@baton_agent", agent);
  for (const [k, v] of Object.entries(spec.env)) {
    if (batch.length > 0) batch.push(";");
    batch.push("set-environment", "-t", sessionTarget(spec.id), k, v);
  }
  if (batch.length > 0) tmux(batch);
  invalidateSession(spec.id);
  if (agent) agentCache.set(spec.id, agent);
  if (!spec.login) armed.add(spec.id);
  return true;
}

/** One read-only control client per open screen. tmux renders ANSI and scrollback
 * in the existing format, on output only. Never change pane size or its environment.
 * A command reply is delimited by its matching %begin / %end, so terminal text
 * beginning with "%" is data, not a notification. */
export function watchScreen(id: string, ansi: boolean, history: number, onScreen: (screen: string) => void, onExit: () => void) {
  const child = spawn(tmuxBin(), ["-L", SOCKET, "-C", "attach-session", "-E", "-f", "ignore-size,read-only", "-t", sessionTarget(id)], {
    env: tmuxEnv(), stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
  const command = ["capture-pane", "-p", "-J", ...(ansi ? ["-e"] : []),
    ...(history ? ["-S", String(-normalizeHistory(history))] : []), "-t", paneTarget(id)].join(" ");
  let end = "", frame: string[] = [];
  let stopped = false, busy = false, dirty = false, paused = false;
  let timer: NodeJS.Timeout | undefined;

  const watchers = noticeWatchers.get(id) ?? new Set<() => void>();
  noticeWatchers.set(id, watchers);
  watchers.add(changed);
  function changed() {
    dirty = true;
    refresh();
  }
  function stop() {
    if (stopped) return;
    watchers.delete(changed);
    if (!watchers.size) noticeWatchers.delete(id);
    stopped = true;
    clearTimeout(timer);
    lines.close();
    child.stdin.end();
    child.kill();
  }
  function exit() {
    if (stopped) return;
    stop();
    onExit();
  }
  function refresh() {
    if (stopped || paused || busy || timer || !dirty) return;
    dirty = false;
    busy = true;
    child.stdin.write(command + "\n");
  }
  child.once("error", exit);
  child.stdin.once("error", exit);
  child.once("close", exit);
  lines.on("line", line => {
    if (stopped) return;
    if (end) {
      if (line === "%error " + end) return exit();
      if (line !== "%end " + end) {
        frame.push(line);
        return;
      }
      const reply = end.endsWith(" 1"); // client command, not the initial attach
      end = "";
      if (reply) {
        busy = false;
        onScreen(frame.join("\n") + "\n");
        // Coalesce bursts into at most one update per display frame.
        if (!stopped) timer = setTimeout(() => { timer = undefined; refresh(); }, 16);
      }
      frame = [];
    } else if (line.startsWith("%begin ")) end = line.slice(7);
    else if (line.startsWith("%exit")) exit();
    else if (/^%(session-changed|output|extended-output|layout-change|window-pane-changed|pane-mode-changed) /.test(line)) {
      changed();
    }
  });
  return { stop, pause() { paused = true; }, resume() { paused = false; refresh(); } };
}
