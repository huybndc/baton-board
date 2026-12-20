import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import path from "node:path";

export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted";

export interface FileChange {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  staged: boolean;
  untracked: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface SessionChanges {
  sessionId: string;
  cwd: string;
  isRepo: boolean;
  branch: string | null;
  clean: boolean;
  files: FileChange[];
  summary: { files: number; additions: number; deletions: number };
  truncated: boolean;
}

export interface SessionFileDiff {
  sessionId: string;
  cwd: string;
  path: string;
  status: ChangeStatus | "clean";
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export class ChangesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const GIT_TIMEOUT_MS = 5000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_DIFF_BYTES = 128 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 256 * 1024;
const BINARY_PROBE_BYTES = 8192;

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return runGit(cwd, args);
  } catch {
    return null;
  }
}

function runGitDiffBounded(cwd: string, args: string[]): { stdout: Buffer; overflow: boolean } {
  const res = spawnSync("git", args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "", "utf8");
  const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const overflow = code === "ENOBUFS";
  if (res.error && !overflow) return { stdout: Buffer.alloc(0), overflow: false };
  return { stdout, overflow };
}

function repoTopLevel(cwd: string): string | null {
  if (!cwd || !existsSync(cwd)) return null;
  const out = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  return out ? out.trim() : null;
}

function currentBranch(cwd: string): string | null {
  const ref = tryGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  if (ref && ref !== "HEAD") return ref;
  const short = tryGit(cwd, ["rev-parse", "--short", "HEAD"])?.trim();
  if (short) return short;
  const sym = tryGit(cwd, ["symbolic-ref", "--short", "HEAD"])?.trim();
  return sym || null;
}

function diffBaseRef(cwd: string): string {
  return tryGit(cwd, ["rev-parse", "--verify", "HEAD"]) !== null ? "HEAD" : EMPTY_TREE_HASH;
}

function mapStatus(x: string, y: string): ChangeStatus {
  const xy = x + y;
  if (xy === "??") return "untracked";
  if (x === "U" || y === "U" || xy === "AA" || xy === "DD") return "conflicted";
  if (x === "R" || y === "R") return "renamed";
  if (x === "C" || y === "C") return "copied";
  if (x === "A" || y === "A") return "added";
  if (x === "D" || y === "D") return "deleted";
  return "modified";
}

interface RawEntry {
  x: string;
  y: string;
  path: string;
  oldPath?: string;
}

export function parsePorcelainZ(raw: string): RawEntry[] {
  const out: RawEntry[] = [];
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (!token || token.length < 4) continue;
    const x = token[0];
    const y = token[1];
    const filePath = token.slice(3);
    if (!filePath) continue;
    if (x === "R" || y === "R" || x === "C" || y === "C") {
      const oldPath = parts[i + 1];
      i++;
      out.push({ x, y, path: filePath, ...(oldPath ? { oldPath } : {}) });
    } else {
      out.push({ x, y, path: filePath });
    }
  }
  return out;
}

interface NumStat {
  additions: number;
  deletions: number;
  binary: boolean;
}

export function parseNumstatZ(raw: string): Map<string, NumStat> {
  const map = new Map<string, NumStat>();
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const tab1 = entry.indexOf("\t");
    if (tab1 < 0) continue;
    const tab2 = entry.indexOf("\t", tab1 + 1);
    if (tab2 < 0) continue;
    const addStr = entry.slice(0, tab1);
    const delStr = entry.slice(tab1 + 1, tab2);
    let filePath = entry.slice(tab2 + 1);
    if (!filePath) {
      // Rename format in -z numstat: "<add>\t<del>\t\0<old>\0<new>"
      const nextNew = parts[i + 2];
      i += 2;
      if (!nextNew) continue;
      filePath = nextNew;
    }
    const binary = addStr === "-" || delStr === "-";
    const prev = map.get(filePath);
    const additions = binary ? 0 : Number.parseInt(addStr, 10) || 0;
    const deletions = binary ? 0 : Number.parseInt(delStr, 10) || 0;
    map.set(filePath, {
      additions: (prev?.additions ?? 0) + additions,
      deletions: (prev?.deletions ?? 0) + deletions,
      binary: (prev?.binary ?? false) || binary,
    });
  }
  return map;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function hasGitSegment(relPath: string): boolean {
  return relPath.split("/").includes(".git");
}

function isInsideRepoRealpath(repoRoot: string, absPath: string): boolean {
  try {
    const realRoot = realpathSync(repoRoot);
    const realTarget = realpathSync(absPath);
    const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (!realTarget.startsWith(rootWithSep)) return false;
    const rel = path.relative(realRoot, realTarget).replace(/\\/g, "/");
    return Boolean(rel) && !hasGitSegment(rel);
  } catch {
    return false;
  }
}

function probeUntracked(repoRoot: string, absPath: string): NumStat {
  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return { additions: 0, deletions: 0, binary: false };
    if (!isInsideRepoRealpath(repoRoot, absPath)) return { additions: 0, deletions: 0, binary: false };
    const fd = openSync(absPath, "r");
    try {
      const probe = Buffer.alloc(Math.min(st.size, BINARY_PROBE_BYTES));
      if (probe.length > 0) readSync(fd, probe, 0, probe.length, 0);
      if (isBinaryBuffer(probe)) return { additions: 0, deletions: 0, binary: true };
    } finally {
      closeSync(fd);
    }
    if (st.size === 0) return { additions: 0, deletions: 0, binary: false };
    if (st.size > MAX_UNTRACKED_COUNT_BYTES) return { additions: 0, deletions: 0, binary: false };
    const text = readFileSync(absPath, "utf8");
    const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
    return { additions: lines, deletions: 0, binary: false };
  } catch {
    return { additions: 0, deletions: 0, binary: false };
  }
}

export function normalizeRepoRelPath(repoRoot: string, rawPath: string): { relPath: string; absPath: string } {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0") || path.isAbsolute(trimmed)) {
    throw new ChangesError(400, "Đường dẫn file không hợp lệ");
  }
  const normalized = trimmed.replace(/\\/g, "/");
  const absPath = path.resolve(repoRoot, normalized);
  const rootWithSep = repoRoot.endsWith(path.sep) ? repoRoot : `${repoRoot}${path.sep}`;
  if (!absPath.startsWith(rootWithSep)) {
    throw new ChangesError(400, "Đường dẫn nằm ngoài thư mục repo");
  }
  const relPath = path.relative(repoRoot, absPath).replace(/\\/g, "/");
  if (!relPath || hasGitSegment(relPath)) {
    throw new ChangesError(400, "Không đọc file nội bộ .git");
  }
  try {
    const lst = lstatSync(absPath);
    if (lst.isSymbolicLink() || !isInsideRepoRealpath(repoRoot, absPath)) {
      throw new ChangesError(400, "Không đọc symlink hoặc đường dẫn ra ngoài repo");
    }
  } catch (err) {
    if (err instanceof ChangesError) throw err;
  }
  return { relPath, absPath };
}

export function sessionChanges(cwd: string, sessionId: string): SessionChanges {
  const root = repoTopLevel(cwd);
  if (!root) {
    return {
      sessionId,
      cwd,
      isRepo: false,
      branch: null,
      clean: true,
      files: [],
      summary: { files: 0, additions: 0, deletions: 0 },
      truncated: false,
    };
  }
  const branch = currentBranch(root);
  const rawStatus = tryGit(root, ["status", "--porcelain=v1", "-uall", "-z"]) ?? "";
  const entries = parsePorcelainZ(rawStatus);
  const baseRef = diffBaseRef(root);
  const rawNumstat = tryGit(root, ["diff", "--numstat", "-z", baseRef]) ?? "";
  const stats = parseNumstatZ(rawNumstat);

  let totalAdd = 0;
  let totalDel = 0;
  const allFiles: FileChange[] = entries.map((e) => {
    const status = mapStatus(e.x, e.y);
    const untracked = status === "untracked";
    const staged = !untracked && e.x !== " " && e.x !== "?";
    const st = untracked
      ? probeUntracked(root, path.resolve(root, e.path))
      : (stats.get(e.path) ?? { additions: 0, deletions: 0, binary: false });
    totalAdd += st.additions;
    totalDel += st.deletions;
    return {
      path: e.path,
      ...(e.oldPath ? { oldPath: e.oldPath } : {}),
      status,
      staged,
      untracked,
      additions: st.additions,
      deletions: st.deletions,
      binary: st.binary,
    };
  });

  const truncated = allFiles.length > MAX_FILES;
  return {
    sessionId,
    cwd,
    isRepo: true,
    branch,
    clean: allFiles.length === 0,
    files: truncated ? allFiles.slice(0, MAX_FILES) : allFiles,
    summary: { files: allFiles.length, additions: totalAdd, deletions: totalDel },
    truncated,
  };
}

/** Decode up to `maxBytes` of UTF-8 without splitting a multi-byte character. */
export function utf8Slice(buf: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  if (buf.length <= maxBytes) return { text: buf.toString("utf8"), truncated: false };
  let end = maxBytes;
  // Walk back over any trailing UTF-8 continuation bytes (10xxxxxx)
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  // If we landed on a multi-byte lead byte whose sequence doesn't fit in maxBytes, exclude it too
  if (end > 0 && buf[end] >= 0xc0) {
    const b = buf[end];
    const seqLen = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
    if (end + seqLen > maxBytes) {
      // end already points to lead byte; slicing to `end` excludes the incomplete char
    }
  }
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

function buildUntrackedDiff(repoRoot: string, relPath: string, absPath: string): { binary: boolean; truncated: boolean; diff: string } {
  if (!existsSync(absPath)) return { binary: false, truncated: false, diff: "" };
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !st.isFile() || !isInsideRepoRealpath(repoRoot, absPath)) {
    throw new ChangesError(400, "Không đọc symlink hoặc đường dẫn ra ngoài repo");
  }
  const readSize = Math.min(st.size, MAX_DIFF_BYTES + 4);
  const buf = Buffer.alloc(readSize);
  const fd = openSync(absPath, "r");
  try {
    if (readSize > 0) readSync(fd, buf, 0, readSize, 0);
  } finally {
    closeSync(fd);
  }
  if (isBinaryBuffer(buf)) return { binary: true, truncated: false, diff: "" };
  const fileTruncated = st.size > MAX_DIFF_BYTES;
  const sliced = utf8Slice(buf, MAX_DIFF_BYTES);
  const content = sliced.text;
  const lines = content === "" ? [] : (content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n"));
  const body = lines.map((l) => `+${l}`).join("\n");
  const header = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n`;
  const finalBuf = Buffer.from(header + body + (body ? "\n" : ""), "utf8");
  const clipped = utf8Slice(finalBuf, MAX_DIFF_BYTES);
  return { binary: false, truncated: fileTruncated || sliced.truncated || clipped.truncated, diff: clipped.text };
}

export function sessionFileDiff(cwd: string, sessionId: string, rawPath: string): SessionFileDiff {
  const root = repoTopLevel(cwd);
  if (!root) throw new ChangesError(400, "Thư mục phiên không phải kho git");
  const { relPath, absPath } = normalizeRepoRelPath(root, rawPath);
  const rawStatus = tryGit(root, ["status", "--porcelain=v1", "-uall", "-z", "--", relPath]) ?? "";
  const entry = parsePorcelainZ(rawStatus).find((e) => e.path === relPath);
  const status: ChangeStatus | "clean" = entry ? mapStatus(entry.x, entry.y) : "clean";

  if (status === "untracked") {
    const u = buildUntrackedDiff(root, relPath, absPath);
    return { sessionId, cwd, path: relPath, status, ...u };
  }

  const baseRef = diffBaseRef(root);
  const { stdout, overflow } = runGitDiffBounded(root, ["diff", "--no-color", baseRef, "--", relPath]);
  const probeText = stdout.subarray(0, Math.min(stdout.length, 4096)).toString("utf8");
  if (/^Binary files .* differ$/m.test(probeText) || /^GIT binary patch$/m.test(probeText)) {
    return { sessionId, cwd, path: relPath, status, binary: true, truncated: false, diff: "" };
  }
  const clipped = utf8Slice(stdout, MAX_DIFF_BYTES);
  return {
    sessionId,
    cwd,
    path: relPath,
    status,
    binary: false,
    truncated: overflow || clipped.truncated,
    diff: clipped.text,
  };
}
