// Folder trust for worktrees Baton creates. An agent CLI asks "do you trust this folder?" for every
// new directory; a worktree Baton made from a repo the user ALREADY trusts is the same code, so it
// is trusted the same way. A folder the user never trusted is added only when the caller that starts
// the session says so (`trust: true`).
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { agyCliDir } from "./paths.ts";

export const agySettingsFile = (home: string | null = null): string =>
  (home === null ? process.env.BATON_AGY_SETTINGS : undefined) ?? path.join(agyCliDir(home), "settings.json");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Antigravity's settings and its trusted list; null when the file is missing or not what we expect,
 *  so it is never created and a broken one is never rewritten. */
function readSettings(file: string): { raw: Record<string, unknown>; list: unknown[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const list = raw.trustedWorkspaces ?? [];
  return Array.isArray(list) ? { raw, list } : null;
}

function writeSettings(file: string, raw: Record<string, unknown>, list: unknown[]): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...raw, trustedWorkspaces: list }, null, 2)}\n`, { mode: statSync(file).mode & 0o777 });
  renameSync(tmp, file);
}

/** Adds `worktree` to Antigravity's trustedWorkspaces when `repoTop` is already in it. Returns true
 *  when the worktree is trusted afterwards. */
export function trustAgyWorktree(repoTop: string, worktree: string, file = agySettingsFile()): boolean {
  const s = readSettings(file);
  if (!s) return false;
  if (s.list.includes(worktree)) return true;
  if (!s.list.includes(repoTop)) return false;
  writeSettings(file, s.raw, [...s.list, worktree]);
  return true;
}

/** For an explicit `trust: true`: adds each folder. The filesystem root and the home directory are
 *  never added (they would trust everything under them). True when all of `folders` end up trusted. */
export function trustAgyFolders(folders: readonly string[], file = agySettingsFile()): boolean {
  const s = readSettings(file);
  if (!s) return false;
  const tooWide = (f: string): boolean => path.resolve(f) === path.parse(path.resolve(f)).root || path.resolve(f) === path.resolve(os.homedir());
  const wanted = [...new Set(folders)];
  const added = wanted.filter((f) => !tooWide(f) && !s.list.includes(f));
  if (added.length > 0) writeSettings(file, s.raw, [...s.list, ...added]);
  return wanted.every((f) => !tooWide(f));
}
