import { dialogRows } from "./chatRoutes.ts";
import { agentStatus, loadPolicy } from "./policy.ts";
import { isAgent, type Agent } from "./agents.ts";
import { classifyScreen, stateOf, type Attention, type SessionState } from "./screen.ts";
import { autoTitle, cleanTitle, projectLabel, readMeta } from "./sessions.ts";
import * as tmux from "./tmux.ts";

interface SnapshotItem {
  id: string;
  kind: "agent-session";
  status: SessionState | "unknown";
  agent: Agent | null;
  attention: Attention;
  activityAt?: string;
  title?: string;
  project?: string;
  startedAt?: string;
}

function timestamp(ms: number): string | undefined {
  const date = new Date(ms);
  return Number.isFinite(ms) && ms > 0 && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function pubSnapshot(): {
  schemaVersion: 1;
  source: "baton";
  generatedAt: string;
  health: { baton: "ok" | "stale" | "unavailable" };
  items: SnapshotItem[];
  quotaResets: { key: string; resetAt: string | null; resetSource: string | null }[];
} {
  const listing = tmux.tmux(["list-panes", "-a", "-F", "#{session_name}\t#{@baton_agent}\t#{@baton_login}\t#{session_activity}"]);
  const items: SnapshotItem[] = [];
  let incomplete = !listing.ok && !listing.noServer;
  const seen = new Set<string>();
  const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (listing.ok) {
    const meta = readMeta();
    for (const line of listing.out.split("\n")) {
      const [name, rawAgent, login, activity] = line.split("\t");
      if (!name?.startsWith(tmux.PREFIX) || login) continue;
      const id = name.slice(tmux.PREFIX.length);
      if (!idPattern.test(id) || seen.has(id)) continue;
      seen.add(id);
      const screen = tmux.capture(id, { maxAgeMs: 0 });
      if (screen === null) incomplete = true;
      const classified = screen?.trim() ? classifyScreen(screen) : null;
      const item: SnapshotItem = {
        id,
        kind: "agent-session",
        status: classified ? stateOf(classified) : "unknown",
        agent: isAgent(rawAgent) ? rawAgent : null,
        attention: classified?.attention ?? null,
      };
      item.activityAt = timestamp(Number(activity) * 1000);
      const m = meta[id];
      if (m && typeof m === "object") {
        const dir = typeof m.worktree?.path === "string" ? m.worktree.path : typeof m.cwd === "string" ? m.cwd : "";
        const project = projectLabel(dir);
        const auto = autoTitle(dir, typeof m.prompt === "string" ? m.prompt : "");
        const title = cleanTitle(m.title) ?? cleanTitle(project && auto.startsWith(project) ? auto.slice(project.length).replace(/^ - /, "") : auto);
        if (title) item.title = title;
        if (project) item.project = project.slice(0, 40);
        item.startedAt = timestamp(m.createdAt_ms);
      }
      items.push(item);
    }
  }
  // Use the board's structured state without importing terminal history on a PUB poll.
  let dialogs: ReturnType<typeof dialogRows> = [];
  try {
    dialogs = dialogRows({ readOnly: true, onReadError: () => { incomplete = true; } });
  } catch {
    incomplete = true;
  }
  for (const row of dialogs) {
    if (!idPattern.test(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const dir = row.worktree?.path ?? row.cwd;
    items.push({
      id: row.id,
      kind: "agent-session",
      status: row.state,
      agent: isAgent(row.agent) ? row.agent : null,
      attention: row.attention,
      title: cleanTitle(row.title) ?? undefined,
      project: typeof dir === "string" ? projectLabel(dir).slice(0, 40) || undefined : undefined,
      activityAt: timestamp(row.activityAt_ms),
      startedAt: timestamp(row.createdAt_ms),
    });
  }
  const health = !incomplete ? "ok" : items.length ? "stale" : "unavailable";
  const policy = loadPolicy();
  const quotaResets = Object.values(policy.logins).flat().map(login => {
    const { key, resetAt, resetSource } = agentStatus(login.agent, policy.rules, new Date(), login);
    return { key, resetAt, resetSource };
  });
  return { quotaResets, schemaVersion: 1, source: "baton", generatedAt: new Date().toISOString(), health: { baton: health }, items };
}
