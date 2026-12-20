import type { DisplayAgentId, Session, SessionStatus } from "../fixtures/data";

export type SortMode = "activity" | "created" | "status";

export const DEFAULT_MAX_PINS = 3;
export const SORT_MODE_KEY = "baton:sort-mode";

export const SORT_MODE_LABELS: Record<SortMode, string> = {
  activity: "Mới hoạt động",
  created: "Mới mở nhất",
  status: "Cần chú ý trước",
};

export const STATUS_RANK: Record<SessionStatus, number> = {
  review: 0,
  quota: 1,
  error: 2,
  interrupted: 2,
  running: 3,
  idle: 4,
  standby: 5,
};

export function readSortMode(): SortMode {
  try {
    const raw = localStorage.getItem(SORT_MODE_KEY);
    if (raw === "activity" || raw === "created" || raw === "status") return raw;
  } catch {
    // ignore storage errors
  }
  return "status";
}

export function writeSortMode(mode: SortMode): void {
  try {
    localStorage.setItem(SORT_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

/** 1-based pinned rank (#1, #2, #3...) or null if unpinned. */
export function pinRankOf(uid: string, pinnedOrder: readonly string[]): number | null {
  const idx = pinnedOrder.indexOf(uid);
  return idx >= 0 ? idx + 1 : null;
}

function activityTimeOf(s: Session): number {
  if (typeof s.activityAt_ms === "number" && Number.isFinite(s.activityAt_ms)) return s.activityAt_ms;
  if (typeof s.createdAt_ms === "number" && Number.isFinite(s.createdAt_ms)) return s.createdAt_ms;
  return 0;
}

function createdTimeOf(s: Session): number {
  if (typeof s.createdAt_ms === "number" && Number.isFinite(s.createdAt_ms)) return s.createdAt_ms;
  return activityTimeOf(s);
}

export interface SortSessionsOptions {
  pinnedOrder: readonly string[];
  sortMode: SortMode;
  standbyOf?: (agent: DisplayAgentId) => boolean;
}

/**
 * Sorts active sessions:
 * 1. Pinned sessions always stay first in exact `pinnedOrder` (#1, #2, #3...).
 * 2. Unpinned sessions follow `sortMode` (chronological by activity/created, or status priority).
 */
export function sortSessions(sessions: readonly Session[], opts: SortSessionsOptions): Session[] {
  const pinMap = new Map<string, number>();
  opts.pinnedOrder.forEach((id, i) => {
    if (!pinMap.has(id)) pinMap.set(id, i);
  });
  const standbyOf = opts.standbyOf ?? (() => false);
  const effStatus = (s: Session): SessionStatus =>
    standbyOf(s.agent) && s.status !== "review" && s.status !== "quota" && s.status !== "error" ? "standby" : s.status;

  return [...sessions].sort((a, b) => {
    const pa = pinMap.get(a.uid);
    const pb = pinMap.get(b.uid);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;

    if (opts.sortMode === "status") {
      const diff = STATUS_RANK[effStatus(a)] - STATUS_RANK[effStatus(b)];
      if (diff !== 0) return diff;
      const actDiff = activityTimeOf(b) - activityTimeOf(a);
      if (actDiff !== 0) return actDiff;
      return createdTimeOf(b) - createdTimeOf(a);
    }

    if (opts.sortMode === "created") {
      const diff = createdTimeOf(b) - createdTimeOf(a);
      if (diff !== 0) return diff;
      return activityTimeOf(b) - activityTimeOf(a);
    }

    // Default: "activity" — newest activity first, tie-break newest created
    const actDiff = activityTimeOf(b) - activityTimeOf(a);
    if (actDiff !== 0) return actDiff;
    return createdTimeOf(b) - createdTimeOf(a);
  });
}

/**
 * Computes the next `pinnedOrder` after dragging `draggedId` onto `targetId` in the visible list.
 * Dropping onto top slots (#1..#maxPins) pins the dragged item at that exact rank while keeping
 * surrounding top items stable so users can pin 1–3 focus sessions effortlessly.
 */
export function reorderOnDrop(
  visibleIds: readonly string[],
  pinnedOrder: readonly string[],
  draggedId: string,
  targetId: string,
  maxPins = DEFAULT_MAX_PINS,
): string[] {
  if (!draggedId || !targetId || draggedId === targetId) return [...pinnedOrder];
  const fromIdx = visibleIds.indexOf(draggedId);
  const toIdx = visibleIds.indexOf(targetId);
  if (fromIdx < 0 || toIdx < 0) return [...pinnedOrder];

  const reordered = [...visibleIds];
  const [moved] = reordered.splice(fromIdx, 1);
  reordered.splice(toIdx, 0, moved);

  const liveSet = new Set(visibleIds);
  const currentPins = pinnedOrder.filter((id) => liveSet.has(id));
  const desiredPinCount = Math.min(
    reordered.length,
    Math.max(currentPins.length, toIdx < maxPins ? toIdx + 1 : currentPins.length),
  );

  // If dragged out past pinned slots and dragged was pinned, unpin it while keeping remaining pins.
  if (toIdx >= maxPins && currentPins.includes(draggedId)) {
    return currentPins.filter((id) => id !== draggedId);
  }

  // Keep up to `Math.max(desiredPinCount, 1)` leading items (capped at maxPins unless user already pinned more).
  const cap = Math.max(maxPins, currentPins.length);
  const count = Math.min(cap, Math.max(desiredPinCount, toIdx + 1));
  return reordered.slice(0, count);
}

/** Toggles pin status for a single session (adds to top slots up to `maxPins`, or unpins). */
export function togglePin(uid: string, pinnedOrder: readonly string[], maxPins = DEFAULT_MAX_PINS): string[] {
  if (pinnedOrder.includes(uid)) return pinnedOrder.filter((id) => id !== uid);
  return [uid, ...pinnedOrder].slice(0, maxPins);
}
