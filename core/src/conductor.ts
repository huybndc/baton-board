// The conductor loop, run by core so no agent has to remember it: watch every child of a head,
// check its work when its turn ends, send it back when a check fails, tell the head, and pack one
// report for Huy once every task is settled. It costs no tokens except an optional reviewer job.
import { closeSync, openSync, readSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { canReview } from "./agents.ts";
import type { Plan } from "./plans.ts";
import { cleanLines, classifyScreen } from "./screen.ts";
import { parseActivity, parseTerminalChoice } from "./prompt.ts";

export interface Accept {
  /** what must be true for the task to count as done */
  doneWhen: string[];
  /** names of allowed commands (see allowedChecks), never commands themselves */
  check: string[];
  /** files, relative to the work folder, the worker must leave behind */
  evidence: string[];
  /** another agent judges every doneWhen line, read-only */
  review: boolean;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  tail: string;
  seconds: number;
}
export interface Criterion {
  item: string;
  pass: boolean;
  evidence: string;
}
export type Verdict = { pass: boolean; criteria: Criterion[]; notVerified: string[] };
export type Reviewed = Verdict | { error: string };

export type ItemStatus = "running" | "checking" | "passed" | "needs_huy";

export interface Item {
  sessionId: string;
  title: string;
  cwd: string;
  agent: string;
  taskId: string | null;
  accept: Accept;
  /** check name → the command it stood for when the session was opened */
  commands: Record<string, string>;
  status: ItemStatus;
  /** 1 = first attempt; MAX_ROUNDS is the last */
  round: number;
  createdAt_ms: number;
  roundAt_ms: number;
  sawWorking: boolean;
  quiet: number;
  alerted: string | null;
  checks: CheckResult[];
  evidence: { file: string; ok: boolean; reason?: string }[];
  verdict: Reviewed | null;
  note: string;
  commits: string[];
  dirty: string[];
  final: string;
  /** the role it was opened with ("review" for a checking session) */
  role?: string | null;
  /** when its current check round really started; null while it waits in the check queue */
  checkingSince_ms?: number | null;
  /** when it last became passed or needs_huy */
  settledAt_ms?: number | null;
  /** a direct review child that passed on the worker's current commit and stood in for the reviewer job */
  reviewedBy?: string | null;
  /** HEAD of its work folder when it passed, kept only when HEAD did not move since its turn began
   *  (a review session: the commit it judged) */
  settledHead?: string | null;
  /** HEAD of its work folder when its current turn began */
  turnHead?: string | null;
  /** HEAD when the session was put on the board: its commits are startHead..HEAD when it has no worktree */
  startHead?: string | null;
  /** opened through the evidence gate: its evidence must stay in its own folder or ~/.local/state */
  gated?: boolean;
}

export interface Board {
  head: string;
  state: "working" | "ready" | "accepted" | "returned" | "skipped";
  skippedHistory?: { at: number; items: Board["items"] }[];
  items: Record<string, Item>;
  /** lines waiting for the head to be free */
  outbox: string[];
  headQuiet: number;
  decisions?: { target: string; text: string; quiet: number }[];
  report: string | null;
  updatedAt_ms: number;
}

export interface ConductorDeps {
  dir: string;
  /** the session's screen; null: no such session */
  /** null: the session is gone; UNREAD_SCREEN: it lives but its screen could not be read now */
  screen: (id: string) => string | null;
  send: (id: string, text: string) => Promise<void>;
  /** Immediate current opener only; never recursively relay a decision. */
  parent?: (id: string) => string | undefined;
  destination?: (id: string) => string | undefined;
  mail?: (id: string, text: string) => void;
  /** Display/report owner may follow retained hierarchy, independently of one-hop decision relay. */
  reportDestination?: (head: string) => string;
  runCheck: (command: string, cwd: string, signal?: AbortSignal) => Promise<{ ok: boolean; tail: string; seconds: number }>;
  review: (item: Item, signal?: AbortSignal) => Promise<Reviewed>;
  /** HEAD commit of a work folder; null when unknown */
  headSha?: (cwd: string) => string | null;
  /** resolves after ms unless the signal aborts first (a fake clock in tests) */
  timer?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** one check round, commands and review together, may take at most this long */
  verifyLimitMs?: number;
  facts: (id: string) => { commits: string[]; dirty: string[]; final: string };
  dialogComplete?: (id: string) => boolean | undefined;
  chatApproval?: (id: string) => { detail: string; path: string; requestId: string } | null;
  onReport?: (head: string, passed: boolean) => void;
  plan: (head: string) => Plan | null;
  now: () => number;
  /** When true, 100% passed boards auto-accept instead of waiting in "ready". */
  autoAcceptPassed?: boolean;
}

export const MAX_ROUNDS = 2;
/** a check round (commands and reviewer) that runs longer goes to Huy so the queue moves on */
export const VERIFY_LIMIT_MS = 25 * 60_000;
const QUIET_TICKS = 3;
/** a session never seen working counts as finished only after this long */
const UNSEEN_MS = 120_000;
const CHECK_NAMES = ["test", "typecheck", "lint", "build", "design:check"];
const PICTURE = /\.(png|jpe?g|gif|webp|mp4)$/i;
const CODE = /\.(?:[cm]?[jt]sx?|py|sh|bash|go|rs|java|kt|swift|rb|php|c|cc|cpp|h|hpp|cs|vue|svelte)$/i;
const TEST_NAME = /\.(?:spec|test)\.[^/]+$/i;
const SOURCE_DIRS = new Set(["src", "test", "tests", "__tests__", "e2e"]);

/** Why a file named as evidence when a session is opened cannot prove anything, or null. Evidence
 *  is an artifact the work leaves: not a file in /tmp, not code or a test (they exist anyway and say
 *  nothing about whether they ran), not outside the work folder except under ~/.local/state. */
/** A live session whose screen could not be read this tick: nothing is judged or typed on it. */
export const UNREAD_SCREEN = "\u0000baton:unread";

export function evidenceProblem(file: string, cwd: string, home: string, scope = true): string | null {
  const full = path.resolve(cwd, file);
  const under = (dir: string): boolean => full === dir || full.startsWith(dir + path.sep);
  const repo = path.resolve(cwd);
  const inside = under(repo);
  if (!inside && under("/tmp")) return `bằng chứng ${file} nằm trong /tmp: file tạm không phải bằng chứng, ghi vào thư mục làm việc hoặc ~/.local/state/`;
  const rel = inside ? path.relative(repo, full) : full;
  if (CODE.test(full) || TEST_NAME.test(full) || rel.split(path.sep).some((p) => SOURCE_DIRS.has(p))) {
    return `bằng chứng ${file} là file mã nguồn hoặc test: nêu file kết quả (báo cáo .md, ảnh, log) và để lệnh kiểm chạy test qua check`;
  }
  if (scope && !inside && !under(path.join(home, ".local", "state"))) return `bằng chứng ${file} nằm ngoài thư mục làm việc ${cwd}: chỉ nhận file trong đó hoặc dưới ~/.local/state/`;
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown, max: number, len: number): string[] | null => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== "string" || x.length > len)) return null;
  return (v as string[]).map((x) => x.trim()).filter(Boolean);
};

/** The acceptance a caller sent, or why it is not enough. */
export function parseAccept(raw: unknown): Accept | string {
  if (!isRecord(raw)) return "accept phải là {doneWhen:[…], check:[…], evidence:[…], review}";
  const doneWhen = strings(raw.doneWhen, 12, 300);
  const check = strings(raw.check, 8, 60);
  const evidence = strings(raw.evidence, 12, 300);
  if (!doneWhen || !check || !evidence) return "accept: doneWhen, check, evidence phải là danh sách chữ ngắn";
  if (doneWhen.length === 0) return "thiếu doneWhen (Xong khi): ghi điều đo được";
  const review = raw.review === true || evidence.some((f) => PICTURE.test(f));
  if (check.length === 0 && evidence.length === 0 && !review) return "cần ít nhất một cách chứng minh: check, evidence hoặc review";
  return { doneWhen, check, evidence, review };
}

/** name → command: the repo's usual npm scripts, plus what Huy listed in baton-policy.json under
 *  conductor.checks.<repo>. A plan is written by an agent, so it may only name these. */
export function allowedChecks(repoDir: string, repoName: string, policy: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const pkg: unknown = JSON.parse(readFileSync(path.join(repoDir, "package.json"), "utf8"));
    const scripts = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts : {};
    for (const n of CHECK_NAMES) if (typeof scripts[n] === "string") out[n] = `npm run ${n}`;
  } catch {
    // no package.json: only the policy's commands
  }
  const conductor = isRecord(policy.conductor) ? policy.conductor : {};
  const checks = isRecord(conductor.checks) ? conductor.checks : {};
  const mine = checks[repoName];
  if (isRecord(mine)) for (const [n, cmd] of Object.entries(mine)) if (typeof cmd === "string" && cmd.trim()) out[n] = cmd;
  return out;
}

/** The reviewer's JSON out of its answer. A pass that did not judge every line is not a pass. */
export function parseVerdict(answer: string, doneWhen: string[]): Reviewed {
  // Scan balanced objects, respecting JSON strings. Prose or a broken opening brace
  // must not swallow the final verdict; unrelated objects must not replace it.
  let o: Record<string, unknown> | undefined;
  for (let from = 0; from < answer.length; from++) {
    if (answer[from] !== "{") continue;
    let depth = 0, quoted = false, escaped = false;
    for (let to = from; to < answer.length; to++) {
      const ch = answer[to];
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const candidate: unknown = JSON.parse(answer.slice(from, to + 1));
          if (isRecord(candidate) && typeof candidate.pass === "boolean" && Array.isArray(candidate.criteria)) o = candidate;
          from = to; // never treat an inner criterion as a verdict
        } catch { /* try the next opening brace */ }
        break;
      }
    }
  }
  if (!o) return { error: "người chấm không trả JSON đọc được có pass/criteria" };
  const criteria = (o.criteria as unknown[]).filter(isRecord).map((c) => ({ item: String(c.item ?? ""), pass: c.pass === true, evidence: String(c.evidence ?? "") }));
  if (criteria.length < doneWhen.length) return { error: `người chấm mới chấm ${criteria.length}/${doneWhen.length} tiêu chí` };
  const remaining = [...criteria];
  for (const item of doneWhen) {
    const at = remaining.findIndex(c => c.item.trim() === item.trim());
    if (at < 0) return { error: `người chấm chưa chấm tiêu chí: ${item}` };
    remaining.splice(at, 1);
  }
  const notVerified = Array.isArray(o.notVerified) ? o.notVerified.map(String) : [];
  return { pass: o.pass === true && criteria.every((c) => c.pass), criteria, notVerified };
}

/** Only session-associated commits qualify; compare bytes, not just a tracked filename. */
function committedEvidence(item: Item, full: string): boolean {
  if (item.commits.length === 0) return false;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", item.cwd, ...args], {timeout:5000, maxBuffer:16 * 1024 * 1024, stdio:["ignore","pipe","ignore"]});
    const root = git("rev-parse", "--show-toplevel").toString().trim();
    const relative = path.relative(realpathSync(root), full);
    if (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return false;
    const contents = readFileSync(full);
    return item.commits.some(commit => {
      const sha = commit.split(/\s/)[0];
      if (!/^[a-f0-9]{7,40}$/.test(sha)) return false;
      try {
        const touched = git("diff-tree", "-m", "--no-commit-id", "--name-only", "-r", "--root", "-z", sha).toString().split("\0");
        if (!touched.includes(relative)) return false;
        return git("show", `${sha}:${relative}`).equals(contents);
      } catch { return false; }
    });
  } catch { return false; }
}

/** Match a literal path with boundaries, preserving spaces and sentence punctuation. */
function referencesFile(text: string, file: string): boolean {
  const boundary = (ch: string | undefined): boolean => ch === undefined || /[\s`"'()[\],;:<>]/.test(ch);
  for (let at = text.indexOf(file); at >= 0; at = text.indexOf(file, at + 1)) {
    const end = at + file.length;
    if (boundary(text[at - 1]) && (boundary(text[end]) || (/[.!?]/.test(text[end] ?? "") && boundary(text[end + 1])))) return true;
  }
  return false;
}

// Read from the end so a large text artifact never becomes a whole-file allocation.
function endsWithVerdict(full: string, size: number, required: string): boolean {
  const fd = openSync(full, "r");
  try {
    const chunk = Buffer.alloc(4096);
    let suffix = Buffer.alloc(0);
    while (size > 0) {
      const length = Math.min(size, chunk.length);
      size -= length;
      if (readSync(fd, chunk, 0, length, size) !== length) return false;
      let end = length;
      if (!suffix.length) while (end > 0 && [10, 13, 32, 9].includes(chunk[end - 1])) end--;
      if (!end) continue;
      const start = chunk.subarray(0, end).lastIndexOf(10) + 1;
      suffix = Buffer.concat([chunk.subarray(start, end), suffix]);
      if (suffix.length > Buffer.byteLength(required)) return false;
      if (start > 0 || size === 0) return suffix.toString("utf8") === required;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

function evidenceFiles(item: Item): Item["evidence"] {
  const verdict = item.verdict && !("error" in item.verdict)
    ? parseVerdict(JSON.stringify(item.verdict), item.accept.doneWhen) : null;
  const baseCounts = new Map<string, number>();
  for (const f of item.accept.evidence) {
    const b = path.basename(f);
    baseCounts.set(b, (baseCounts.get(b) ?? 0) + 1);
  }
  let realCwd: string | null = null;
  try { realCwd = realpathSync(item.cwd); } catch { realCwd = null; }
  return item.accept.evidence.map((file) => {
    try {
      const full = realpathSync(path.resolve(item.cwd, file));
      // A gated item is held to the rule in its real folder. An older one keeps its outside files, but a
      // name that passes the rule may not reach, through a link, a file that fails it.
      const named = evidenceProblem(file, item.cwd, os.homedir());
      if (item.gated && named) return { file, ok: false, reason: named };
      const escaped = !named && evidenceProblem(full, realCwd ?? item.cwd, os.homedir());
      if (escaped) return { file, ok: false, reason: `${escaped} (qua liên kết)` };
      const st = statSync(full);
      if ([path.resolve(item.cwd, file), full].some(name => name.split(path.sep).some(part => /^\.env/i.test(part)))) {
        return { file, ok: false, reason: "file được bảo vệ" };
      }
      if (st.isFile() && [file, full].some(name => /\.(?:md|markdown|txt|rst)$/i.test(name))) {
        const required = item.accept.doneWhen.join("\n").match(/KẾT LUẬN: (?:XONG|ĐẠT|PASS)(?![\p{L}\p{N}_])/u)?.[0];
        if (required && !endsWithVerdict(full, st.size, required)) {
          return { file, ok: false, reason: `dòng cuối phải là ${required}` };
        }
      }
      const refs = [file];
      if (realCwd) {
        const rel = path.relative(realCwd, full);
        if (rel && !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel) && !refs.includes(rel)) refs.push(rel);
      }
      const base = path.basename(file);
      if (base && baseCounts.get(base) === 1 && !refs.includes(base)) refs.push(base);
      const reviewed = verdict && "pass" in verdict && verdict.pass && verdict.notVerified.length === 0
        && verdict.criteria.some(c => refs.some(ref => referencesFile(c.evidence, ref)));
      return { file, ok: st.isFile() && st.size > 0 && Boolean(st.mtimeMs >= item.createdAt_ms || reviewed || committedEvidence(item, full)) };
    } catch { return { file, ok: false }; }
  });
}

const failures = (item: Item): string[] => [
  ...item.checks.filter((c) => !c.ok).map((c) => `lệnh ${c.name} đỏ: ${c.tail.replace(/\s+/g, " ").slice(-400)}`),
  ...item.evidence.filter((e) => !e.ok).map((e) => `thiếu bằng chứng ${e.file} (${e.reason ?? "file phải có thật, không rỗng, mới hoặc được xác minh bằng commit/review"})`),
  ...(item.verdict && !("error" in item.verdict) && !item.verdict.pass
    ? item.verdict.criteria.filter((c) => !c.pass).map((c) => `chưa đạt "${c.item}": ${c.evidence}`)
    : []),
];

const cell = (s: string): string => s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();

export function buildReport(board: Board, plan: Plan | null): string {
  const items = Object.values(board.items);
  const passed = items.filter((i) => i.status === "passed").length;
  const lines = [`# ${plan?.title ?? "Kết quả đợt việc"}`, "", `${passed}/${items.length} việc đạt.`, "", "| Mục | Đạt/Hỏng | Bằng chứng |", "|---|---|---|"];
  const unverified: string[] = [];
  for (const i of items) {
    const proof = [
      ...i.checks.map((c) => `${c.name} ${c.ok ? "xanh" : "đỏ"} (${c.seconds}s)`),
      ...i.evidence.map((e) => `${e.file}: ${e.ok ? "có" : "thiếu"}`),
      ...(i.verdict && !("error" in i.verdict) ? i.verdict.criteria.map((c) => `${c.item}: ${c.pass ? "đạt" : "hỏng"}, ${c.evidence}`) : []),
      ...(i.note ? [i.note] : []),
    ];
    lines.push(`| ${cell(i.title)} | ${i.status === "passed" ? "Đạt" : "Hỏng, cần bạn"} | ${cell(proof.join("; ")) || "không có"} |`);
    if (i.reviewedBy && i.status === "passed") { /* its own review session judged every line */ }
    else if (!i.verdict || "error" in i.verdict) unverified.push(...i.accept.doneWhen.map((d) => `${i.title}: "${d}" chưa có ai chấm riêng`));
    else unverified.push(...i.verdict.notVerified.map((v) => `${i.title}: ${v}`));
    if (i.dirty.length) unverified.push(`${i.title}: còn ${i.dirty.length} file chưa commit`);
  }
  for (const i of items) {
    lines.push("", `## ${i.title}`, `Thư mục: ${i.cwd}`, ...i.commits.map((c) => `- ${c}`));
    if (i.final) lines.push("", ...i.final.split("\n").slice(-8).map((l) => `> ${l}`));
  }
  lines.push("", "## Chưa verify", ...(unverified.length ? unverified.map((u) => `- ${u}`) : ["- Không có"]));
  return `${lines.join("\n")}\n`;
}

function terminalApproval(screen: string): string {
  const box = parseTerminalChoice(screen);
  if (box) return [box.said, box.header, box.question, ...box.options.map((o, i) =>
    `${i + 1}. ${o.label}${o.recommended ? " (Recommended)" : ""}${o.description ? "\n" + o.description : ""}`)].filter(Boolean).join("\n");
  // Unrecognised layout: quote only the current request, never a transcript dump.
  const lines = cleanLines(screen);
  const start = lines.findLastIndex(l => /\?|\[(?:y\/n|n\/y)\]|\(y\/n\)|waiting for (your )?approval/i.test(l));
  if (start < 0) return "Mở terminal để xem yêu cầu.";
  let from = start;
  while (from > 0 && /^\s*(?:\$ |Bash\()/.test(lines[from - 1])) from--;
  return lines.slice(from).join("\n");
}

function notificationText(text: string): string {
  // Do not export commands or context containing protected files or credentials.
  return /(?:^|[\s/"'=])\.env[\w.-]*\b|-----BEGIN [^\n]*PRIVATE KEY-----|(?:password|api[_-]?key|token|secret)["']?\s*[:=]|authorization:\s*bearer/i.test(text)
    ? "Nội dung được bảo vệ. Mở phiên để xem yêu cầu." : text;
}

const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  t.unref?.();
  signal.addEventListener("abort", () => clearTimeout(t), { once: true });
});

export function createConductor(deps: ConductorDeps) {
  const boards = new Map<string, Board>();
  const root = path.join(deps.dir, "conductor");
  try {
    for (const name of readdirSync(root)) {
      if (!name.endsWith(".json")) continue;
      try {
        const b = JSON.parse(readFileSync(path.join(root, name), "utf8")) as Board;
        // a check cut off by a restart is run again
        for (const i of Object.values(b.items)) if (i.status === "checking") Object.assign(i, { status: "running", quiet: 0, sawWorking: false, checkingSince_ms: null });
        boards.set(b.head, b);
      } catch {
        // a broken file leaves the others
      }
    }
  } catch {
    // nothing saved yet
  }

  // What each board looked like when last written, without its time. A save with nothing new is skipped:
  // every write fires the "conductor" event and each open page downloads the whole board list again.
  const written = new Map<string, string>();
  const content = (b: Board): string => JSON.stringify({ ...b, updatedAt_ms: 0 });
  for (const b of boards.values()) written.set(b.head, content(b));
  const save = (b: Board): void => {
    const now = content(b);
    if (written.get(b.head) === now) return;
    b.updatedAt_ms = deps.now();
    mkdirSync(root, { recursive: true });
    const file = path.join(root, `${b.head}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(b));
    renameSync(`${file}.tmp`, file);
    written.set(b.head, now);
  };

  // One check at a time: the machine is shared with the workers.
  let chain: Promise<void> = Promise.resolve();

  const settled = (i: Item): boolean => i.status === "passed" || i.status === "needs_huy";
  const busyLead = (id: string): boolean => Object.values(boards.get(id)?.items ?? {}).some((i) => !settled(i));

  function complete(b: Board): boolean {
    const items = Object.values(b.items);
    return items.length > 0 && items.every(i => i.status === "passed" && i.checks.every(c => c.ok) && i.evidence.every(e => e.ok) && (!i.verdict || ("pass" in i.verdict && i.verdict.pass)));
  }

  function deferActive(b: Board, item: Item): boolean {
    const screen = deps.screen(item.sessionId);
    const st = screen === null ? null : classifyScreen(screen, deps.now());
    const active = screen === UNREAD_SCREEN || (st && (st.busy || parseActivity(screen!, st).kind === "background"));
    if (!active && !st?.attention && !st?.interactiveMenu && !busyLead(item.sessionId)) return false;
    Object.assign(item, { status: "running", quiet: 0, sawWorking: item.sawWorking || Boolean(active), checkingSince_ms: null });
    save(b);
    return true;
  }

  /** A direct child opened with role review that passed on the worker's current commit. */
  function reviewedByChild(item: Item): string | null {
    if (item.dirty.length) return null;
    const head = deps.headSha?.(item.cwd);
    if (!head) return null;
    const kids = Object.values(boards.get(item.sessionId)?.items ?? {})
      .filter((k) => k.role === "review" && canReview(k.agent, item.agent) && k.status === "passed" && k.settledHead === head && k.turnHead === head)
      .sort((x, y) => (x.settledAt_ms ?? 0) - (y.settledAt_ms ?? 0));
    return kids.at(-1)?.sessionId ?? null;
  }

  async function verify(b: Board, item: Item, signal?: AbortSignal): Promise<void> {
    if (deferActive(b, item)) return;
    const stopped = (): boolean => signal?.aborted === true;
    item.checkingSince_ms = deps.now();
    const closedAtStart = deps.screen(item.sessionId) === null;
    item.checks = [];
    for (const name of item.accept.check) {
      const cmd = item.commands[name];
      const r = cmd ? await deps.runCheck(cmd, item.cwd, signal) : { ok: false, tail: "lệnh kiểm không được phép", seconds: 0 };
      if (stopped()) return;
      item.checks.push({ name, ...r });
    }
    Object.assign(item, deps.facts(item.sessionId));
    item.verdict = null;
    item.reviewedBy = null;
    item.evidence = evidenceFiles(item);
    const mechanical = item.checks.every((c) => c.ok) && !item.evidence.some(e => e.reason) && item.accept.evidence.every(file => {
      try { const st = statSync(path.resolve(item.cwd, file)); return st.isFile() && st.size > 0; } catch { return false; }
    });
    if (mechanical) item.reviewedBy = reviewedByChild(item);
    if (mechanical && item.accept.review && !item.reviewedBy) {
      if (deferActive(b, item)) return;
      const verdict = await deps.review(item, signal);
      if (stopped()) return;
      item.verdict = verdict;
      item.evidence = evidenceFiles(item);
    }
    if (deferActive(b, item)) return;
    const bad = failures(item);
    // Each failure keeps its name: a long log tail is cut, not the next failure.
    const listed = bad.map((x) => x.length > Math.max(80, Math.floor(600 / bad.length)) ? `${x.slice(0, Math.max(80, Math.floor(600 / bad.length)) - 1)}…` : x).join(" | ");
    if (item.verdict && "error" in item.verdict) {
      item.status = "needs_huy";
      item.note = `không chấm được: ${item.verdict.error}`;
    } else if (bad.length === 0) {
      item.status = "passed";
      item.note = item.reviewedBy ? `đã kiểm bởi phiên ${item.reviewedBy}`
        : deps.screen(item.sessionId) === null && item.verdict && "pass" in item.verdict && item.verdict.pass ? "đã kiểm bởi review" : "";
    } else if (item.round < MAX_ROUNDS && deps.screen(item.sessionId) !== null) {
      item.round++;
      Object.assign(item, { status: "running", quiet: 0, sawWorking: false, roundAt_ms: deps.now(), turnHead: deps.headSha?.(item.cwd) ?? null });
      await deps.send(item.sessionId, `Baton kiểm chưa đạt (vòng ${item.round}/${MAX_ROUNDS}). Chỉ sửa đúng các mục này, không sửa test để lấy xanh: ${bad.join(" | ")}`);
      if (stopped()) return;
    } else {
      item.status = "needs_huy";
      // Only a session that was gone before its check began could not be sent back; otherwise say what failed.
      item.note = closedAtStart ? `phiên đã đóng trước khi kiểm xong; hỏng: ${listed}`
        : deps.screen(item.sessionId) === null ? `phiên đóng trong lúc kiểm; hỏng: ${listed}`
        : `hỏng sau ${item.round} vòng: ${listed}`;
    }
    item.checkingSince_ms = null;
    if (settled(item)) {
      item.settledAt_ms = deps.now();
      const head = item.status === "passed" ? deps.headSha?.(item.cwd) ?? null : null;
      item.settledHead = head && head === item.turnHead ? head : null;
    }
    const word = item.status === "passed" ? "ĐẠT" : item.status === "running" ? `chưa đạt, đã trả sửa vòng ${item.round}` : `HỎNG, cần Huy (${item.note})`;
    b.outbox.push(`"${item.title}" (${item.sessionId.slice(0, 8)}): ${word}.`);
    save(b);
  }

  /** A settled child that is working again (sent back by the head or by Huy) is judged again. */
  function reopen(b: Board, item: Item): void {
    const screen = deps.screen(item.sessionId);
    if (screen === null || screen === UNREAD_SCREEN || !classifyScreen(screen, deps.now()).busy) return;
    Object.assign(item, { status: "running", round: 1, quiet: 0, sawWorking: true, roundAt_ms: deps.now(), alerted: null, note: "", settledAt_ms: null, reviewedBy: null, settledHead: null, turnHead: deps.headSha?.(item.cwd) ?? null });
    b.state = "working";
    b.report = null;
  }

  async function look(b: Board, item: Item): Promise<void> {
    const screen = deps.screen(item.sessionId);
    if (screen === null) {
      // Closure ends the turn, not the acceptance check. A short-lived reviewer may
      // have left all its evidence before the first tick; keep the same check queue.
      if (busyLead(item.sessionId)) return;
      queueVerify(b, item);
      return;
    }
    if (screen === UNREAD_SCREEN) return;
    const st = classifyScreen(screen, deps.now());
    if (st.busy || parseActivity(screen, st).kind === "background") {
      Object.assign(item, { sawWorking: true, quiet: 0, alerted: null });
      return;
    }
    if (st.attention || st.interactiveMenu) {
      const kind = st.attention === "quota" ? "hết quota" : st.attention === "error" ? "báo lỗi" : "cần duyệt";
      if (kind === "cần duyệt") {
        const chat = deps.chatApproval?.(item.sessionId);
        const link = chat?.path ?? `/session/${encodeURIComponent(item.sessionId)}?tab=terminal`;
        const notice = `${notificationText(item.title)} cần duyệt\n${notificationText(chat?.detail ?? terminalApproval(screen))}\n${link}`;
        const identity = JSON.stringify([chat?.requestId, notice]);
        if (item.alerted !== identity) {
          b.outbox.push(notice);
          item.alerted = identity;
        }
      } else if (item.alerted !== kind) {
        b.outbox.push(`"${item.title}" (${item.sessionId.slice(0, 8)}) ${kind}.`);
        item.alerted = kind;
      }
      item.quiet = 0;
      return;
    }
    item.alerted = null;
    item.quiet++;
    const started = deps.dialogComplete?.(item.sessionId) ?? (item.sawWorking || deps.now() - item.roundAt_ms >= UNSEEN_MS);
    if (item.quiet < QUIET_TICKS || !started || busyLead(item.sessionId)) return;
    queueVerify(b, item);
  }

  function queueVerify(b: Board, item: Item): void {
    item.status = "checking";
    item.checkingSince_ms = null;
    chain = chain.then(() => bounded(b, item)).catch((e) => {
      Object.assign(item, { status: "needs_huy", note: `Baton kiểm lỗi: ${e instanceof Error ? e.message : String(e)}`, checkingSince_ms: null, settledAt_ms: deps.now() });
      save(b);
    });
  }

  /** One round under a time limit: past it the round is stopped and handed to Huy, and the queue moves on. */
  async function bounded(b: Board, item: Item): Promise<void> {
    const limit = deps.verifyLimitMs ?? VERIFY_LIMIT_MS;
    const ctl = new AbortController();
    let over = false;
    const clock = (deps.timer ?? wait)(limit, ctl.signal).then(() => { over = true; });
    try {
      await Promise.race([verify(b, item, ctl.signal), clock]);
    } finally {
      ctl.abort();
    }
    if (!over) return;
    const minutes = Math.round(limit / 60_000);
    Object.assign(item, { status: "needs_huy", note: `quá trần ${minutes} phút cho một lượt kiểm (lệnh và chấm); Baton dừng lượt này để hàng kiểm đi tiếp`, checkingSince_ms: null, settledAt_ms: deps.now() });
    b.outbox.push(`"${item.title}" (${item.sessionId.slice(0, 8)}): HỎNG, cần Huy (${item.note}).`);
    save(b);
  }

  async function pack(b: Board): Promise<void> {
    if (b.state !== "working") return;
    const items = Object.values(b.items);
    if (items.length === 0 || !items.every(settled)) return;
    const plan = deps.plan(b.head);
    const opened = new Set(items.flatMap((i) => (i.taskId ? [i.taskId] : [])));
    if (plan?.waves.some((w) => w.tasks.some((t) => !t.done && !t.sessionId && !opened.has(t.id)))) return;
    b.report = buildReport(b, plan);
    writeFileSync(path.join(root, `${b.head}.report.md`), b.report);
    const passed = items.filter((i) => i.status === "passed").length;
    if (deps.autoAcceptPassed && complete(b)) {
      b.state = "accepted";
      // The board is keyed by its head, but this auto-accept is a child result.
      // A reachable head already gets it via the outbox, even between turns.
      if (deps.screen(b.head) === null) deps.onReport?.(b.head, true);
      b.outbox.push(`Baton đã tự nhận báo cáo (${passed}/${items.length} việc đạt): ${path.join(root, `${b.head}.report.md`)}.`);
      return;
    }
    b.state = "ready";
    b.outbox.push(`Baton đã đóng gói báo cáo: ${path.join(root, `${b.head}.report.md`)}. Đầu não phải tự kiểm kết quả; với việc ĐẠT và trong phạm vi đã giao, chạy python3 core/bin/finish.py <id> --merge-into main --close để chốt/đóng phiên con (chỉ dùng --merge-into main khi được giao quyền gộp; nếu chỉ được giao commit thì giữ nhánh, bỏ --merge-into main), rồi tóm tắt ngay kèm link .report.md cho Huy, không chờ Huy bấm Nhận. Không bấm "Nhận" thay Huy trên UI; không sửa hoặc thay file .report.md. Việc ngoài phạm vi (UI chưa duyệt, deploy, đụng dữ liệu thật, khó hoàn tác) phải dừng hỏi Huy.`);
    if (!complete(b)) deps.onReport?.(b.head, false);
  }

  function reportDeliveryTarget(b: Board): string {
    const transferred = deps.destination?.(b.head) ?? b.head;
    if (transferred !== b.head) return transferred;
    return deps.screen(b.head) === null ? deps.reportDestination?.(b.head) ?? b.head : b.head;
  }

  async function deliver(b: Board): Promise<void> {
    const destination = reportDeliveryTarget(b);
    const source = destination === b.head ? "Baton" : `Baton (báo cáo ${b.head.slice(0, 8)})`;
    const screen = deps.screen(destination);
    if (screen === null) {
      if (deps.mail && b.outbox.length) {
        deps.mail(destination, `${source}: ${b.outbox.join(" ")}`);
        b.outbox = [];
        b.headQuiet = 0;
      }
      return;
    }
    if (screen === UNREAD_SCREEN) return;
    const st = classifyScreen(screen, deps.now());
    // Only "quiet twice" matters; stopping at 2 keeps an idle board unchanged, so it is not rewritten (19/12).
    b.headQuiet = st.busy || st.attention || st.interactiveMenu ? 0 : Math.min(b.headQuiet + 1, 2);
    if (b.headQuiet < 2 || b.outbox.length === 0) return;
    const text = `${source}: ${b.outbox.join(" ")}`;
    await deps.send(destination, text);
    b.outbox = [];
    b.headQuiet = 0;
  }

  async function deliverDecisions(b: Board): Promise<void> {
    for (const notice of [...(b.decisions ?? [])]) {
      const target = deps.destination ? deps.destination(notice.target) : notice.target;
      // The owner's queued decision already reaches this parent after closure/handoff.
      // Keep delayed parent notices when the owner outbox was delivered earlier.
      const inOwnerOutbox = b.outbox.some(text => notice.text.includes(text));
      if (!target || target === b.head || (target === reportDeliveryTarget(b) && inOwnerOutbox)) {
        b.decisions!.splice(b.decisions!.indexOf(notice), 1);
        save(b);
        continue;
      }
      const screen = deps.screen(target);
      if (screen === null) {
        if (!deps.mail) continue;
        deps.mail(target, notice.text);
      } else if (screen === UNREAD_SCREEN) {
        continue;
      } else {
        const st = classifyScreen(screen, deps.now());
        notice.quiet = st.busy || st.attention || st.interactiveMenu ? 0 : notice.quiet + 1;
        if (notice.quiet < 2) continue;
        try { await deps.send(target, notice.text); }
        catch { notice.quiet = 0; continue; } // keep it queued without blocking other boards
      }
      b.decisions!.splice(b.decisions!.indexOf(notice), 1);
      save(b);
    }
  }

  let ticking = false;

  return {
    canHandoff(from: string, to: string): boolean {
      return !ticking && !boards.has(to) && !Object.values(boards.get(from)?.items ?? {}).some(i => i.status === "checking");
    },
    handoff(from: string, to: string): () => void {
      const b = boards.get(from);
      if (!b) return () => {};
      const items = {...b.items};
      delete items[to]; // an existing worker promoted to head no longer judges itself
      const moved = {...b, items, head:to, headQuiet:0};
      save(moved);
      rmSync(path.join(root, `${from}.json`), { force: true });
      boards.delete(from);
      boards.set(to, moved);
      return () => { boards.delete(to); boards.set(from,b); };
    },
    watch(head: string, child: Pick<Item, "sessionId" | "title" | "cwd" | "agent" | "taskId" | "accept" | "commands" | "role" | "gated">): void {
      let b = boards.get(head);
      if (!b || b.state === "accepted" || b.state === "skipped") boards.set(head, (b = { head, state: "working", items: {}, skippedHistory: b?.skippedHistory, outbox: b?.outbox ?? [], decisions: b?.decisions ?? [], headQuiet: 0, report: null, updatedAt_ms: 0 }));
      // a task opened again replaces its earlier attempt
      if (child.taskId) for (const [id, i] of Object.entries(b.items)) if (i.taskId === child.taskId && i.status !== "passed") delete b.items[id];
      const now = deps.now();
      b.items[child.sessionId] = { ...child, role: child.role ?? null, checkingSince_ms: null, settledAt_ms: null, reviewedBy: null, settledHead: null, turnHead: deps.headSha?.(child.cwd) ?? null, startHead: deps.headSha ? deps.headSha(child.cwd) : undefined, status: "running", round: 1, createdAt_ms: now, roundAt_ms: now, sawWorking: false, quiet: 0, alerted: null, checks: [], evidence: [], verdict: null, note: "", commits: [], dirty: [], final: "" };
      b.state = "working";
      b.report = null;
      save(b);
    },
    async tick(): Promise<void> {
      if (ticking) return;
      ticking = true;
      try {
        for (const b of boards.values()) {
          const closed = b.state === "accepted" || b.state === "skipped";
          if (closed && b.outbox.length === 0 && !b.decisions?.length) continue;
          if (!closed) {
            for (const item of Object.values(b.items)) {
              if (item.status === "running") await look(b, item);
              else if (settled(item)) reopen(b, item);
            }
            await pack(b);
          }
          await deliverDecisions(b);
          await deliver(b);
          save(b);
        }
      } finally {
        ticking = false;
      }
    },
    /** resolves when no check is running */
    idle: (): Promise<void> => chain,
    list: (): Board[] => [...boards.values()],
    skip(head: string) {
      const b = boards.get(head);
      if (!b || b.state !== "ready" || complete(b)) return { ok: false as const, status: 409, error: "Chỉ bỏ qua được báo cáo đang chờ và còn mục chưa đạt." };
      (b.skippedHistory ??= []).push({ at: deps.now(), items: structuredClone(b.items) });
      b.state = "skipped";
      save(b);
      return { ok: true as const };
    },
    /** Huy takes the report, or sends it back with what is missing. */
    async decide(head: string, d: { accept: boolean; note?: string }): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
      const b = boards.get(head);
      if (!b) return { ok: false, status: 404, error: "không có đợt việc này" };
      if (b.state !== "ready") return { ok: false, status: 409, error: "chưa có báo cáo chờ nhận" };
      if (d.accept && !complete(b)) return { ok: false, status: 409, error: "Còn mục chưa kiểm đủ." };
      if (!d.accept && !d.note?.trim()) return { ok: false, status: 400, error: "trả lại thì ghi thiếu gì" };
      b.state = d.accept ? "accepted" : "returned";
      // A manual decision resolves the pending reminder on the next scan.
      const text = d.accept ? "Huy đã NHẬN báo cáo." : `Huy TRẢ LẠI báo cáo: ${d.note!.replace(/\s+/g, " ").trim().slice(0, 500)}`;
      b.outbox.push(text);
      const parent = deps.parent?.(head);
      if (parent && parent !== head) (b.decisions ??= []).push({ target: parent, text: `Baton: Báo cáo của phiên ${head}: ${text} Báo cáo: ${path.join(root, `${head}.report.md`)}. Đọc để nghiệm thu và đề xuất bước tiếp theo.`, quiet: 0 });
      save(b);
      return { ok: true };
    },
  };
}

export type Conductor = ReturnType<typeof createConductor>;
