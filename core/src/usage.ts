// Tokens a session has used, read from the agents' own local records (no API call, no tokens):
// Claude: `message.usage` in the transcript JSONL. Antigravity: `gen_metadata` rows of its
// conversation DB (protobuf; usage in fields 1.4.2 input, 1.4.3 output, 1.4.9 thinking, 1.4.5 cache read).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { agyCliDir, claudeProjectDir } from "./paths.ts";

export interface SessionUsage {
  input: number;
  output: number;
  thinking: number;
  cache_read: number;
  cache_write: number;
  /** input + output + thinking + cache_write: what the session generated or sent fresh. */
  total: number;
  /** model calls counted */
  calls: number;
  source: string | null;
}

const empty = (): SessionUsage => ({ input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0, total: 0, calls: 0, source: null });
const finish = (u: SessionUsage): SessionUsage => ({ ...u, total: u.input + u.output + u.thinking + u.cache_write });

export const agyConversationsDir = (home: string | null = null): string =>
  (home === null ? process.env.BATON_AGY_CONVERSATIONS : undefined) ?? path.join(agyCliDir(home), "conversations");

function varint(b: Uint8Array, i: number): [number, number] {
  let r = 0;
  let mul = 1;
  for (;;) {
    if (i >= b.length) throw new RangeError("truncated varint");
    const x = b[i++];
    r += (x & 0x7f) * mul;
    mul *= 128;
    if (!(x & 0x80)) return [r, i];
  }
}

/** Every varint field in a protobuf message, keyed by its path ("1.4.2"), nested up to 6 levels. */
export function protoVarints(b: Uint8Array, prefix = "", depth = 0, out = new Map<string, number>()): Map<string, number> {
  let i = 0;
  try {
    while (i < b.length) {
      let key: number;
      [key, i] = varint(b, i);
      const f = Math.floor(key / 8);
      const wt = key & 7;
      if (f === 0) return out;
      const p = prefix ? `${prefix}.${f}` : String(f);
      if (wt === 0) {
        let v: number;
        [v, i] = varint(b, i);
        if (!out.has(p)) out.set(p, v);
      } else if (wt === 2) {
        let n: number;
        [n, i] = varint(b, i);
        if (depth < 6) protoVarints(b.subarray(i, i + n), p, depth + 1, out);
        i += n;
      } else if (wt === 1) i += 8;
      else if (wt === 5) i += 4;
      else return out;
    }
  } catch {
    // a half-written row: keep what was read
  }
  return out;
}

/** The bytes of the first length-delimited field at `fields` (outermost first), or null. */
export function protoBytes(b: Uint8Array, fields: readonly number[]): Uint8Array | null {
  const [want, ...rest] = fields;
  let i = 0;
  try {
    while (i < b.length) {
      let key: number;
      [key, i] = varint(b, i);
      const wt = key & 7;
      if (wt === 0) [, i] = varint(b, i);
      else if (wt === 2) {
        let n: number;
        [n, i] = varint(b, i);
        if (Math.floor(key / 8) === want) {
          const sub = b.subarray(i, i + n);
          return rest.length > 0 ? protoBytes(sub, rest) : sub;
        }
        i += n;
      } else if (wt === 1) i += 8;
      else if (wt === 5) i += 4;
      else return null;
    }
  } catch {
    // a half-written row
  }
  return null;
}

/** Antigravity's last answer in words: `steps` rows of type 15 (model response), field 20.8 (the
 *  response as shown) or 20.1. "" when the database cannot be read or holds none. */
export function agyFinal(dbFile: string): string {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    for (const row of db.prepare("select step_payload from steps where step_type = 15 order by idx desc limit 50").all() as { step_payload: Uint8Array | null }[]) {
      if (!row.step_payload) continue;
      const bytes = protoBytes(row.step_payload, [20, 8]) ?? protoBytes(row.step_payload, [20, 1]);
      const text = bytes ? Buffer.from(bytes).toString("utf8").trim() : "";
      if (text) return text;
    }
  } catch {
    // locked, or another schema: the caller falls back to the screen
  } finally {
    db?.close();
  }
  return "";
}

export function agyUsage(dbFile: string): SessionUsage {
  const u = empty();
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    for (const row of db.prepare("select data from gen_metadata").all() as { data: Uint8Array }[]) {
      const f = protoVarints(row.data);
      if (![...f.keys()].some((k) => k.startsWith("1.4."))) continue;
      u.calls++;
      u.input += f.get("1.4.2") ?? 0;
      u.output += f.get("1.4.3") ?? 0;
      u.thinking += f.get("1.4.9") ?? 0;
      u.cache_read += f.get("1.4.5") ?? 0;
    }
  } finally {
    db.close();
  }
  return finish({ ...u, source: path.basename(dbFile, ".db") });
}

/** `folder` named as itself somewhere in `hay`: a worktree ".../fix" is not ".../fix-2". */
function namesFolder(hay: Buffer, folder: Buffer): boolean {
  for (let i = hay.indexOf(folder); i >= 0; i = hay.indexOf(folder, i + 1)) {
    const end = i + folder.length;
    if (!/^-[A-Za-z0-9]/.test(hay.toString("latin1", end, end + 2))) return true;
  }
  return false;
}

/** Antigravity's own record of the latest conversation started in each folder. */
function agyFolderMap(dir: string): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(readFileSync(path.join(dir, "..", "cache", "last_conversations.json"), "utf8"));
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const touchedAt = (dbFile: string): number => Math.max(statSync(dbFile).mtimeMs, existsSync(`${dbFile}-wal`) ? statSync(`${dbFile}-wal`).mtimeMs : 0);

/** The Antigravity conversation of a session: touched since the session started and run in its cwd.
 *  Antigravity's folder record decides; without one, the newest database that names the folder and
 *  is not recorded for another (agents often mention each other's worktrees). */
export function findAgyConversation(cwd: string, sinceMs: number, dir = agyConversationsDir()): string | null {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".db"));
  } catch {
    return null;
  }
  const folders = agyFolderMap(dir);
  const own = `${folders[cwd]}.db`;
  if (names.includes(own) && touchedAt(path.join(dir, own)) >= sinceMs - 60_000) return path.join(dir, own);
  const elsewhere = new Set(Object.entries(folders).filter(([folder]) => folder !== cwd).map(([, id]) => `${id}.db`));
  const needle = Buffer.from(cwd);
  const recent = names
    .filter((n) => !elsewhere.has(n))
    .map((n) => {
      const f = path.join(dir, n);
      return { f, mtime: touchedAt(f) };
    })
    .filter((x) => x.mtime >= sinceMs - 60_000)
    .sort((a, b) => b.mtime - a.mtime);
  for (const { f } of recent) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(f, { readOnly: true });
      for (const row of db.prepare("select step_payload from steps limit 40").all() as { step_payload: Uint8Array | string | null }[]) {
        const v = row.step_payload;
        if (v && namesFolder(Buffer.from(v as Uint8Array), needle)) return f;
      }
    } catch {
      // locked or not a conversation DB
    } finally {
      db?.close();
    }
  }
  return null;
}

export function claudeUsage(id: string, cwd: string, home: string | null = null): SessionUsage {
  const file = path.join(claudeProjectDir(cwd, home), `${id}.jsonl`);
  const u = empty();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return u;
  }
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let e: { type?: string; message?: { id?: string; usage?: Record<string, number> } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const m = e.message;
    if (e.type !== "assistant" || !m?.usage) continue;
    if (m.id) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
    }
    u.calls++;
    u.input += m.usage.input_tokens ?? 0;
    u.output += m.usage.output_tokens ?? 0;
    u.cache_read += m.usage.cache_read_input_tokens ?? 0;
    u.cache_write += m.usage.cache_creation_input_tokens ?? 0;
  }
  return finish({ ...u, source: file });
}

/** `home`: the login folder the session runs on, null for the agent's own. */
export function sessionUsage(id: string, agent: string | null, cwd: string | null, createdAtMs: number, home: string | null = null): SessionUsage | null {
  if (!cwd) return null;
  if (agent === "claude") return claudeUsage(id, cwd, home);
  if (agent === "antigravity") {
    const f = findAgyConversation(cwd, createdAtMs, agyConversationsDir(home));
    return f ? agyUsage(f) : empty();
  }
  return null;
}

/** Dialog drivers report disjoint counts, except Codex and ACP which include caches
 * in input and reasoning in output. Never count a cached read or reasoning twice. */
export function dialogTokens(agent: string, raw: unknown, calls = 1): SessionUsage | undefined {
  if (!raw || typeof raw !== "object") return;
  const fields = raw as Record<string, unknown>;
  const n = (key: string) => {
    const value = fields[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
  };
  const inclusive = agent === "codex" || agent === "copilot";
  const thinking = n("thinking_tokens") || n("reasoningOutputTokens") || n("thoughtTokens");
  const cache_read = n("cache_read_input_tokens") || n("cache_read_tokens") || n("cachedInputTokens") || n("cachedReadTokens");
  const cache_write = n("cache_creation_input_tokens") || n("cachedWriteTokens");
  const input = inclusive ? Math.max(0, n("inputTokens") - cache_read - cache_write) : n("input_tokens");
  const output = inclusive ? Math.max(0, n("outputTokens") - thinking) : n("output_tokens");
  return finish({ ...empty(), input, output, thinking, cache_read, cache_write, calls });
}

export function dialogUsage(meta: {id:string; agent?:string; cwd:string; home:string|null}, log: readonly import("./chat.ts").Stamped[]): SessionUsage | null {
  const agent = meta.agent ?? "claude";
  const sum = empty();
  for (const e of log) {
    if (e.t === "usage") {
      // Codex updates contain the whole thread so far, including previous turns.
      Object.assign(sum, e.usage, {calls:sum.calls+1});
    } else if (e.t === "turn_end" && e.usage) {
      for (const key of ["input","output","thinking","cache_read","cache_write","calls"] as const) sum[key] += e.usage[key];
    }
  }
  if (sum.calls) return finish(sum);
  const nativeId = log.findLast(e => e.t === "init")?.sessionId;
  if (agent === "claude") return claudeUsage(meta.id,meta.cwd,meta.home);
  if (agent === "antigravity" && nativeId && /^[\w-]+$/.test(nativeId)) {
    const file = path.join(agyConversationsDir(meta.home), nativeId+".db");
    if (existsSync(file)) return agyUsage(file);
  }
  return null;
}
