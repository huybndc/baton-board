// Nền sáng/tối: theo máy, hoặc chọn tay và nhớ trên trình duyệt này.
// index.html lặp lại phép chọn này để đặt nền trước khi React vẽ (test/theme.test.ts giữ hai nơi khớp nhau).
import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";

export const THEME_KEY = "baton.theme";
const EVENT = "baton:theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function parsePref(value: unknown): ThemePref {
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveTheme(pref: ThemePref, systemDark: boolean): Theme {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref;
}

function readPref(): ThemePref {
  try {
    return parsePref(globalThis.localStorage?.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

function apply(pref: ThemePref): void {
  const theme = resolveTheme(pref, window.matchMedia(DARK_QUERY).matches);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#121316" : "#f3f4f6");
}

export function useTheme(): [ThemePref, (next: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(readPref);

  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const sync = () => {
      const next = readPref();
      setPref(next);
      apply(next);
    };
    sync();
    media.addEventListener("change", sync);
    window.addEventListener("storage", sync);
    window.addEventListener(EVENT, sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener(EVENT, sync);
    };
  }, []);

  const choose = (next: ThemePref) => {
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Private mode: the choice lasts until the next reload.
    }
    setPref(next);
    apply(next);
    window.dispatchEvent(new Event(EVENT));
  };

  return [pref, choose];
}
