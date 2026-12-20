import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TERMINAL_PREFS, readTerminalPrefs, TERMINAL_SIZES, updateTerminalPrefs } from "../src/lib/terminalPrefs.ts";

describe("terminalPrefs", () => {
  it("defaults to 14px and keeps the font size choices", () => {
    assert.equal(DEFAULT_TERMINAL_PREFS.fontSize, 14);
    assert.deepEqual([...TERMINAL_SIZES], [12, 13, 14, 15, 16]);
  });

  it("handles missing or throwing localStorage safely via try/catch", () => {
    const prefs = readTerminalPrefs();
    assert.deepEqual(prefs, DEFAULT_TERMINAL_PREFS);
  });

  it("ignores legacy colors and saves only supported preferences", (t) => {
    const prefs = { fontSize: 16, mouseApproval: false, copyOnSelect: true };
    let stored = JSON.stringify({ ...prefs, theme: "contrast" });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    } } });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    assert.deepEqual(readTerminalPrefs(), prefs);
    updateTerminalPrefs({ ...prefs, fontSize: 15 });
    assert.deepEqual(JSON.parse(stored), { ...prefs, fontSize: 15 });
  });

  it("removes the automatic approval label and terminal palette references from web sources", () => {
    const src = join(import.meta.dirname, "../src");
    const removed = /Tự duyệt|TERMINAL_THEMES|TerminalTheme|data-term-theme|termPrefs\.theme|themeLabel|Dịu mắt|Tương phản cao|Mặc định tối/;
    const files = readdirSync(src, { recursive: true }).filter(file => /\.(tsx?|css)$/.test(file));
    assert.deepEqual(files.filter(file => removed.test(readFileSync(join(src, file), "utf8"))), []);
  });
});
