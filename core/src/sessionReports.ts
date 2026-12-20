import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = join(homedir(), "agent-notes/tools/session-report.py");
const root = resolve(process.env.SESSION_REPORTS_DIR || join(homedir(), "agent-notes/reports"));

export function validReportPath(path: unknown, allowArchive: boolean): path is string {
  if (typeof path !== "string" || !path.endsWith(".md") || path.includes("\0") || resolve(path) !== path) return false;
  return dirname(path) === join(root, "inbox") || (allowArchive && dirname(path) === join(root, "archive"));
}

async function command(...args: string[]) {
  const { stdout } = await run("python3", [script, ...args], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

export async function listReports(archive: boolean) {
  return JSON.parse(await command("list", "--json", ...(archive ? ["--archive"] : [])));
}

async function show(path: string) {
  return JSON.parse(await command("show", "--json", path));
}

export async function openReport(path: string) {
  await command("seen", path);
  return show(path);
}

export async function finishReport(path: string): Promise<number> {
  try {
    await command("done", path);
    return 0;
  } catch (error) {
    if ((error as {code?:number}).code !== 2) throw error;
    // Read the current count, even if notes changed after opening.
    const { pendingNotes } = await show(path);
    if (!Number.isInteger(pendingNotes) || pendingNotes <= 0) throw error;
    return pendingNotes;
  }
}

export function sweepReports() {
  return command("sweep");
}
