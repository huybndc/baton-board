import { useCallback, useState } from "react";

// Keeps a UI choice (tab, view, filter) across page reloads.
export function usePersistedChoice<T extends string>(
  key: string,
  allowed: readonly T[] | null,
  fallback: T,
): [T, (next: T) => void] {
  const storageKey = `baton.ui.${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw !== null && (!allowed || allowed.includes(raw as T)) ? (raw as T) : fallback;
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey],
  );
  return [value, set];
}
