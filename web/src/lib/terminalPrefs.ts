import { useSyncExternalStore } from "react";

export const TERMINAL_SIZES = [12, 13, 14, 15, 16] as const;
export type TerminalFontSize = (typeof TERMINAL_SIZES)[number];

export interface TerminalPrefs {
  fontSize: TerminalFontSize;
  mouseApproval: boolean;
  copyOnSelect: boolean;
}

const STORAGE_KEY = "baton:terminal-prefs";
const EVENT_NAME = "baton:terminal-prefs";

export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = {
  fontSize: 14,
  mouseApproval: true,
  copyOnSelect: false,
};

function isValidSize(v: unknown): v is TerminalFontSize {
  return typeof v === "number" && (TERMINAL_SIZES as readonly number[]).includes(v);
}

export function readTerminalPrefs(): TerminalPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_TERMINAL_PREFS;
    const parsed = JSON.parse(raw) as Partial<TerminalPrefs> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULT_TERMINAL_PREFS;
    return {
      fontSize: isValidSize(parsed.fontSize) ? parsed.fontSize : DEFAULT_TERMINAL_PREFS.fontSize,
      mouseApproval: typeof parsed.mouseApproval === "boolean" ? parsed.mouseApproval : DEFAULT_TERMINAL_PREFS.mouseApproval,
      copyOnSelect: typeof parsed.copyOnSelect === "boolean" ? parsed.copyOnSelect : DEFAULT_TERMINAL_PREFS.copyOnSelect,
    };
  } catch {
    return DEFAULT_TERMINAL_PREFS;
  }
}

export function applyTerminalPrefsToDom(prefs: TerminalPrefs): void {
  try {
    const root = document.documentElement;
    root.style.setProperty("--term-size", `${prefs.fontSize}px`);
  } catch {
    // non-DOM environment
  }
}

let cachedPrefs: TerminalPrefs = typeof window !== "undefined" ? readTerminalPrefs() : DEFAULT_TERMINAL_PREFS;
if (typeof document !== "undefined") {
  applyTerminalPrefsToDom(cachedPrefs);
}

function subscribe(listener: () => void): () => void {
  const sync = () => {
    cachedPrefs = readTerminalPrefs();
    applyTerminalPrefsToDom(cachedPrefs);
    listener();
  };
  window.addEventListener(EVENT_NAME, sync);
  window.addEventListener("storage", sync);
  return () => {
    window.removeEventListener(EVENT_NAME, sync);
    window.removeEventListener("storage", sync);
  };
}

export function updateTerminalPrefs(patch: Partial<TerminalPrefs>): TerminalPrefs {
  const next: TerminalPrefs = {
    fontSize: isValidSize(patch.fontSize) ? patch.fontSize : cachedPrefs.fontSize,
    mouseApproval: typeof patch.mouseApproval === "boolean" ? patch.mouseApproval : cachedPrefs.mouseApproval,
    copyOnSelect: typeof patch.copyOnSelect === "boolean" ? patch.copyOnSelect : cachedPrefs.copyOnSelect,
  };
  cachedPrefs = next;
  applyTerminalPrefsToDom(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage quota or private mode; keep in-memory state working.
  }
  try {
    window.dispatchEvent(new Event(EVENT_NAME));
  } catch {
    // ignore
  }
  return next;
}

export function useTerminalPrefs(): [TerminalPrefs, (patch: Partial<TerminalPrefs>) => void] {
  const prefs = useSyncExternalStore(subscribe, () => cachedPrefs, () => DEFAULT_TERMINAL_PREFS);
  return [prefs, updateTerminalPrefs];
}
