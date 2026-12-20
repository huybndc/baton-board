import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sessionChanges, sessionFileDiff, utf8Slice, type ChangeStatus } from "./changes.ts";
import {
  buildDiffDigest,
  buildFilesFingerprint,
  peekCachedGroqSummary,
  summarizeSnapshotDigest,
  type SummaryOptions,
} from "./groqSummary.ts";
import { batonHome } from "./paths.ts";

export type TimelineTrigger = "turn" | "manual";

export interface TimelineFileMeta {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface TimelineFileDiff {
  binary: boolean;
  truncated: boolean;
  diff: string;
}

export interface TimelineGroqSummary {
  source: "groq" | "fallback";
  headline: string;
  bullets: string[];
}

export interface TimelinePointSummary {
  pointId: string;
  at: number;
  trigger: TimelineTrigger;
  label: string;
  branch: string | null;
  hash: string;
  summary: { files: number; additions: number; deletions: number };
  files: TimelineFileMeta[];
  groq?: TimelineGroqSummary;
}

export interface TimelinePoint extends TimelinePointSummary {
  diffs: Record<string, TimelineFileDiff>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POINT_ID_RE = /^pt-[0-9a-z-]+$/i;
const MAX_POINTS = 20;
const MAX_FILES_PER_POINT = 50;
const MAX_FILE_DIFF_BYTES = 32 * 1024;
const MAX_TOTAL_DIFF_BYTES = 128 * 1024;
const MAX_LABEL_LEN = 160;

const lastObservedState = new Map<string, string>();

export function resetTimelineObserver(): void {
  lastObservedState.clear();
}

function timelinesDir(): string {
  return path.join(batonHome(), "timelines");
}

function timelineFile(sessionId: string): string {
  if (!UUID_RE.test(sessionId)) throw new Error("invalid sessionId for timeline");
  return path.join(timelinesDir(), `${sessionId}.json`);
}

function readPoints(sessionId: string): TimelinePoint[] {
  try {
    const file = timelineFile(sessionId);
    if (!existsSync(file)) return [];
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as TimelinePoint[]) : [];
  } catch {
    return [];
  }
}

function writePoints(sessionId: string, points: TimelinePoint[]): void {
  const dir = timelinesDir();
  mkdirSync(dir, { recursive: true });
  const target = timelineFile(sessionId);
  const tmp = `${target}.${process.pid}.${Date.now()}.${randomBytes(2).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(points));
  renameSync(tmp, target);
}

function cleanLabel(raw: string | undefined, fallback: string): string {
  const s = (raw ?? "").replace(/\s+/g, " ").trim();
  const text = s || fallback;
  return text.length > MAX_LABEL_LEN ? `${text.slice(0, MAX_LABEL_LEN - 1)}…` : text;
}

export function listTimelinePoints(sessionId: string): TimelinePointSummary[] {
  return readPoints(sessionId)
    .map(({ diffs: _d, ...meta }) => meta)
    .reverse();
}

export function getTimelinePoint(sessionId: string, pointId: string): TimelinePoint | null {
  if (!POINT_ID_RE.test(pointId)) return null;
  const pts = readPoints(sessionId);
  return pts.find((p) => p.pointId === pointId) ?? null;
}

export function captureTimelinePoint(
  cwd: string,
  sessionId: string,
  opts: { trigger?: TimelineTrigger; label?: string; force?: boolean } = {},
): { created: boolean; point: TimelinePoint | null; reason?: string } {
  if (!UUID_RE.test(sessionId)) return { created: false, point: null, reason: "invalid-session-id" };
  const ch = sessionChanges(cwd, sessionId);
  if (!ch.isRepo) return { created: false, point: null, reason: "not-a-repo" };
  if (ch.clean && !opts.force) return { created: false, point: null, reason: "clean" };

  const files: TimelineFileMeta[] = ch.files.slice(0, MAX_FILES_PER_POINT).map((f) => ({
    path: f.path,
    ...(f.oldPath ? { oldPath: f.oldPath } : {}),
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    binary: f.binary,
  }));

  const diffs: Record<string, TimelineFileDiff> = {};
  let remaining = MAX_TOTAL_DIFF_BYTES;
  const hasher = createHash("sha256");
  hasher.update(`${ch.branch ?? ""}\n`);

  for (const f of files) {
    hasher.update(`${f.status}:${f.path}:${f.additions}:${f.deletions}:${f.binary ? 1 : 0}\n`);
    if (f.binary) {
      diffs[f.path] = { binary: true, truncated: false, diff: "" };
      continue;
    }
    if (remaining <= 0) {
      diffs[f.path] = { binary: false, truncated: true, diff: "" };
      continue;
    }
    try {
      const d = sessionFileDiff(cwd, sessionId, f.path);
      if (d.binary) {
        diffs[f.path] = { binary: true, truncated: false, diff: "" };
        continue;
      }
      const limit = Math.min(MAX_FILE_DIFF_BYTES, remaining);
      const sliced = utf8Slice(Buffer.from(d.diff, "utf8"), limit);
      const usedBytes = Buffer.byteLength(sliced.text, "utf8");
      remaining = Math.max(0, remaining - usedBytes);
      diffs[f.path] = { binary: false, truncated: d.truncated || sliced.truncated, diff: sliced.text };
      hasher.update(sliced.text);
    } catch {
      // skip symlink or unreadable path
    }
  }

  const hash = hasher.digest("hex").slice(0, 16);
  const existing = readPoints(sessionId);
  const last = existing[existing.length - 1];
  if (last && last.hash === hash && !opts.force) {
    return { created: false, point: last, reason: "unchanged" };
  }

  // Method A: reuse already-cached Groq summary for the exact same repo diff (0 extra API calls)
  const { digest } = buildDiffDigest(cwd, sessionId, ch);
  const cachedGroq = peekCachedGroqSummary(cwd, buildFilesFingerprint(ch.branch, ch.files, [digest]));

  const trigger: TimelineTrigger = opts.trigger ?? "turn";
  const now = Date.now();
  const fallbackLabel =
    trigger === "manual"
      ? `Mốc lưu tay (${ch.summary.files} file, +${ch.summary.additions} -${ch.summary.deletions})`
      : `Xong lượt (${ch.summary.files} file, +${ch.summary.additions} -${ch.summary.deletions})`;
  const point: TimelinePoint = {
    pointId: `pt-${now.toString(36)}-${randomBytes(3).toString("hex")}`,
    at: now,
    trigger,
    label: cleanLabel(opts.label ?? cachedGroq?.headline, fallbackLabel),
    branch: ch.branch,
    hash,
    summary: ch.summary,
    files,
    ...(cachedGroq ? { groq: { source: "groq", headline: cachedGroq.headline, bullets: cachedGroq.bullets } } : {}),
    diffs,
  };

  const next = [...existing, point].slice(-MAX_POINTS);
  writePoints(sessionId, next);
  return { created: true, point };
}

/** Method A on-demand Groq summary for a saved checkpoint: persists to disk so each point calls Groq at most once. */
export async function summarizeTimelinePoint(
  sessionId: string,
  pointId: string,
  opts: SummaryOptions = {},
): Promise<{ cached: boolean; point: TimelinePoint } | null> {
  if (!UUID_RE.test(sessionId) || !POINT_ID_RE.test(pointId)) return null;
  const pts = readPoints(sessionId);
  const idx = pts.findIndex((p) => p.pointId === pointId);
  if (idx < 0) return null;
  const current = pts[idx];
  if (current.groq?.source === "groq" && !opts.refresh) {
    return { cached: true, point: current };
  }

  const lines: string[] = [
    `Branch: ${current.branch ?? "(none)"}`,
    "Files:",
    ...current.files.slice(0, 30).map((f) => `${f.status} ${f.path} (+${f.additions} -${f.deletions})`),
    "",
    "Diff excerpts:",
  ];
  let budget = 8000;
  for (const f of current.files.slice(0, 10)) {
    const d = current.diffs[f.path];
    if (!d || d.binary || !d.diff || budget <= 200) continue;
    const snippet = d.diff.slice(0, Math.min(1600, budget));
    lines.push(`--- ${f.path} ---\n${snippet}`);
    budget -= snippet.length;
  }

  const groq = await summarizeSnapshotDigest(lines.join("\n"), opts);
  if (groq) {
    const latestPts = readPoints(sessionId);
    const latestIdx = latestPts.findIndex((p) => p.pointId === pointId);
    const base = latestIdx >= 0 ? latestPts[latestIdx] : current;
    const updated: TimelinePoint = {
      ...base,
      label: cleanLabel(groq.headline, base.label),
      groq: { source: "groq", headline: groq.headline, bullets: groq.bullets },
    };
    if (latestIdx >= 0) {
      latestPts[latestIdx] = updated;
      writePoints(sessionId, latestPts);
    }
    return { cached: false, point: updated };
  }

  const fallback: TimelineGroqSummary = {
    source: "fallback",
    headline: current.label,
    bullets: current.files.slice(0, 4).map((f) => `${f.path} (+${f.additions} -${f.deletions})`),
  };
  return { cached: false, point: { ...current, groq: fallback } };
}

/** Records a 0-token checkpoint only when a session transitions from `working` to `waiting`/`idle`. */
export function observeSessionState(sessionId: string, state: string, cwd: string | null, label?: string): boolean {
  const prev = lastObservedState.get(sessionId);
  lastObservedState.set(sessionId, state);
  if (prev !== "working" || (state !== "waiting" && state !== "idle") || !cwd) return false;
  try {
    return captureTimelinePoint(cwd, sessionId, { trigger: "turn", label }).created;
  } catch {
    return false;
  }
}
