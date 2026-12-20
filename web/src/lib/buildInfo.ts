// What a build says about itself: written to Baton's home by scripts/build-info.ts at
// `baton-live.sh update`, served at /api/build-info, read by the "Có bản mới" notice. No React: the build script and tests load it.

export type BuildAgent = "claude" | "antigravity" | "codex" | "copilot";

export type BuildCommit = { repo: "web" | "core"; sha: string; subject: string; agent: BuildAgent | null; at: number };

export type BuildInfo = {
  /** The entry script of this build, so a notice only trusts the info of the build it is offering. */
  entry: string | null;
  builtAt: string;
  /** The Baton session whose agent ran the update; null when run from a plain terminal. */
  sessionId: string | null;
  agent: BuildAgent | null;
  /** Newest first, web and core together, since the previous build. */
  commits: BuildCommit[];
  /** Uncommitted edits went into the build too. */
  dirty: boolean;
  /** HEAD of each repo at build time: the next build lists commits after these. */
  heads?: { web: string | null; core: string | null };
};

export const AGENT_NAME: Record<BuildAgent, string> = { claude: "Claude", antigravity: "Antigravity", codex: "Codex", copilot: "Copilot" };

export function cleanSubject(subject: string): string {
  const s = subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, "").trim();
  return s.charAt(0).toLocaleUpperCase("vi") + s.slice(1);
}

const TRAILER = /^co-authored-by:\s*(.+)$/gim;

export function agentFromMessage(message: string): BuildAgent | null {
  for (const [, who] of message.matchAll(TRAILER)) {
    const w = who.toLowerCase();
    if (w.includes("copilot")) return "copilot";
    if (w.includes("claude") || w.includes("anthropic")) return "claude";
    if (w.includes("codex") || w.includes("openai")) return "codex";
    if (w.includes("antigravity") || w.includes("gemini")) return "antigravity";
  }
  return null;
}

/** Records from `git log --format=%H%x1f%s%x1f%ct%x1f%B%x1e`. */
export function parseLog(text: string, repo: BuildCommit["repo"]): BuildCommit[] {
  return text
    .split("\x1e")
    .map((r) => r.replace(/^\n+/, ""))
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, at, body = ""] = r.split("\x1f");
      return { repo, sha, subject: cleanSubject(subject), agent: agentFromMessage(body), at: Number(at) };
    });
}

export const NOTICE_LINES = 3;

export type NoticeLine = { subject: string; other: BuildAgent | null };

/** The few lines the notice shows; `other` names the agent when it is not the one who reloaded. */
export function noticeOf(info: BuildInfo, max = NOTICE_LINES): { lines: NoticeLine[]; more: number; dirty: boolean } {
  const newest = [...info.commits].sort((a, b) => b.at - a.at);
  return {
    lines: newest.slice(0, max).map((c) => ({ subject: c.subject, other: c.agent && c.agent !== info.agent ? c.agent : null })),
    more: Math.max(0, newest.length - max),
    dirty: info.dirty,
  };
}

export function isBuildAgent(v: unknown): v is BuildAgent {
  return typeof v === "string" && v in AGENT_NAME;
}
