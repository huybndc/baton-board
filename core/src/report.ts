// A finished (or running) session in one small answer, so whoever coordinates agents reads this
// instead of screens, diffs and transcripts: state, commits, uncommitted files, tokens, last words.
import path from "node:path";
import { gitRaw, readMeta } from "./sessions.ts";
import { classifyScreen, cleanLines, stateOf, type SessionState } from "./screen.ts";
import * as tmux from "./tmux.ts";
import { claudeFinal } from "./transcript.ts";
import { readChatMeta, dialogSnapshot } from "./chatRoutes.ts";
import { dialogUsage, agyConversationsDir, agyFinal, sessionUsage, type SessionUsage } from "./usage.ts";

export const FINAL_MAX = 1500;
const LIST_MAX = 100;
const SCREEN_LINES = 30;

export interface Report {
  state: SessionState | "gone";
  agent: string | null;
  /** the account the session runs on; null for the agent's own login */
  accountId: string | null;
  cwd: string;
  branch: string | null;
  /** the commit the worktree was forked from; null for a session without a worktree */
  base: string | null;
  commitsAhead: { sha: string; subject: string }[];
  dirty: string[];
  usage: SessionUsage | null;
  final: string;
}

/** At most `FINAL_MAX` characters, keeping the start (the result) and the end (checks, open items). */
export function clipFinal(text: string): string {
  if (text.length <= FINAL_MAX) return text;
  const gap = "\n…\n";
  const head = 1000;
  return `${text.slice(0, head)}${gap}${text.slice(-(FINAL_MAX - head - gap.length))}`;
}

const tryGit = (cwd: string, args: string[]): string => {
  try {
    return gitRaw(cwd, ["--no-optional-locks", ...args]);
  } catch {
    return "";
  }
};

/** For a worktree whose meta has no base: the commit its branch was created at, which git keeps as
 *  the oldest entry of the branch's reflog. */
function createdAt(cwd: string, branch: string): string | null {
  return tryGit(cwd, ["log", "-g", "--format=%H", `refs/heads/${branch}`, "--"]).trim().split("\n").at(-1) || null;
}

function commitsSince(cwd: string, base: string): Report["commitsAhead"] {
  return tryGit(cwd, ["log", `--max-count=${LIST_MAX}`, "--format=%h%x09%s", `${base}..HEAD`, "--"])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
}

function dirtyFiles(cwd: string): string[] {
  const parts = tryGit(cwd, ["status", "--porcelain=v1", "-z"]).split("\0");
  const files: string[] = [];
  for (let i = 0; i < parts.length && files.length < LIST_MAX; i++) {
    if (parts[i].length < 4) continue;
    files.push(parts[i].slice(3));
    if (/^.?[RC]/.test(parts[i].slice(0, 2))) i++; // a rename carries its old name as the next entry
  }
  return files;
}

function usageOf(id: string, agent: string | null, cwd: string, createdAtMs: number, home: string | null): SessionUsage | null {
  try {
    return sessionUsage(id, agent, cwd, createdAtMs, home);
  } catch {
    return null; // an agent's database locked mid-write
  }
}

export function sessionReport(id: string): Report | null {
  const meta = readMeta()[id];
  const chat = meta ? null : readChatMeta(id);
  if (chat) {
    const { row, log, final } = dialogSnapshot(chat);
    const cwd = chat.cwd;
    const base = chat.worktree ? chat.worktree.base ?? createdAt(cwd,chat.worktree.branch) : null;
    return {
      state: chat.closed ? "gone" : row.attention ? "waiting" : row.state,
      agent: row.agent, accountId: row.accountId, cwd, base,
      branch: tryGit(cwd, ["branch","--show-current"]).trim() || chat.worktree?.branch || null,
      commitsAhead: base ? commitsSince(cwd,base) : [], dirty: dirtyFiles(cwd),
      usage: dialogUsage(chat,log), final: clipFinal(final),
    };
  }
  const live = meta ? undefined : tmux.listSessions().find((s) => s.id === id);
  const cwd = meta?.worktree?.path ?? meta?.cwd ?? live?.cwd;
  if (!cwd) return null;
  const agent = meta?.agent ?? live?.agent ?? null;
  const screen = tmux.capture(id, { history: 200 });
  const finalScreen = screen ?? tmux.endedScreen(id, { history: 200 });
  const base = meta?.worktree ? (meta.worktree.base ?? createdAt(cwd, meta.worktree.branch)) : null;
  const home = meta?.home ?? null;
  const usage = usageOf(meta?.dialog?.nativeId ?? id, agent, cwd, meta?.createdAt_ms ?? 0, home);
  let words = "";
  if (agent === "claude") words = claudeFinal(meta?.dialog?.nativeId ?? id, cwd, home);
  else if (agent === "antigravity" && usage?.source) words = agyFinal(path.join(agyConversationsDir(home), `${usage.source}.db`));
  return {
    state: screen === null ? "gone" : stateOf(classifyScreen(screen)),
    agent,
    accountId: meta?.accountId ?? null,
    cwd,
    branch: tryGit(cwd, ["branch", "--show-current"]).trim() || meta?.worktree?.branch || null,
    base,
    commitsAhead: base ? commitsSince(cwd, base) : [],
    dirty: dirtyFiles(cwd),
    usage,
    final: words ? clipFinal(words) : cleanLines(finalScreen ?? "").slice(-SCREEN_LINES).join("\n").slice(-FINAL_MAX),
  };
}
