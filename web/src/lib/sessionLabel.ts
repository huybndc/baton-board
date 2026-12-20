export const SCRATCH_CWD = "/home/dev/projects/_scratch";
export const isScratch = (cwd?: string | null) => cwd?.replace(/\/+$/, "") === SCRATCH_CWD;

// Name of an open session: the task is the headline, the repo a small caption under it (the agent is already shown beside it).
const PROJECT_NAMES: Record<string, string> = { baton_old: "Baton", Baton: "Baton", alpha_app: "Alpha", beta_old: "Beta", Beta: "Beta", Prompting: "Prompting", gamma_old: "Gamma", Gamma: "Gamma", "mini-projects": "Mini projects" };

/** Same rule as core's projectLabel: the repo folder in the path, under the name Huy uses. */
export function projectOf(dir: string): string {
  const parts = dir.split("/").filter(Boolean);
  const i = parts.findIndex((x) => x.replace(/\.worktrees$/, "") in PROJECT_NAMES);
  if (i < 0) return parts.at(-1) ?? dir;
  const name = PROJECT_NAMES[parts[i].replace(/\.worktrees$/, "")];
  const rest = parts.slice(i + 1).map((x) => x.replace(/\.worktrees$/, "")).filter((x) => x !== "app" || parts.length === i + 2);
  return [...new Set([name, ...rest].map((x) => x.replace(/[-_]+/g, " ")))].join(" ");
}

/** The task part of a stored title, without the agent or repo it already starts with. */
export function taskOf(summary: string, agent: string, project: string): string {
  let t = summary.trim();
  for (const p of [agent, project]) {
    const m = new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?:-|\u00b7|:)\\s*`, "i").exec(t);
    if (m) t = t.slice(m[0].length);
  }
  return t;
}

export function sessionLabel(s: { dir: string; rawCwd?: string | null; summary: string }, agent: string): { project: string; task: string } {
  const cwd = s.rawCwd || s.dir;
  const folder = projectOf(cwd);
  const project = isScratch(cwd) ? "Hỏi nhanh" : folder;
  // Terminal titles still carry the original folder prefix.
  return { project, task: taskOf(s.summary, agent, folder) || project };
}
