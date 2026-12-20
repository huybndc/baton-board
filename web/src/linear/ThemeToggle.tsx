import type { ReactNode } from "react";
import { useTheme, type ThemePref } from "../lib/theme";

const OPTIONS: [ThemePref, string, ReactNode][] = [
  ["system", "Theo máy", <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>],
  ["light", "Sáng", <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" /></>],
  ["dark", "Tối", <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />],
];

/** Three-way theme switch: follow the system, or pin light or dark. */
export function ThemeToggle() {
  const [pref, setPref] = useTheme();
  return (
    <div className="ln-theme" role="group" aria-label="Nền sáng hay tối">
      {OPTIONS.map(([value, label, icon]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={pref === value}
          className={pref === value ? "on" : ""}
          onClick={() => setPref(value)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {icon}
          </svg>
        </button>
      ))}
    </div>
  );
}
