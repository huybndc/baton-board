import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_HANGING_INDENT_COLUMNS, hangingIndentColumns, terminalSurfaceLayout } from "../src/lib/terminalFit.ts";

describe("terminal soft wrap", () => {
  it("wrap layout fills the width and soft-wraps instead of growing to the widest line", () => {
    const wrap = terminalSurfaceLayout(true);
    assert.match(wrap.surface, /\bw-full\b/);
    assert.doesNotMatch(wrap.surface, /w-max|min-w-full/);
    assert.match(wrap.line, /whitespace-pre-wrap/);
    assert.match(wrap.line, /overflow-wrap:anywhere/);
    const noWrap = terminalSurfaceLayout(false);
    assert.match(noWrap.surface, /w-max/);
    assert.equal(noWrap.line, "whitespace-pre");
  });

  it("hangs continuation rows under indents, bullets and box borders", () => {
    assert.equal(hangingIndentColumns("plain text"), 0);
    assert.equal(hangingIndentColumns("    indented code"), 4);
    assert.equal(hangingIndentColumns("● Đã sửa xong"), 2);
    assert.equal(hangingIndentColumns("  ⎿  Read 84 lines"), 5);
    assert.equal(hangingIndentColumns("│ > Try edit"), 2);
    assert.equal(hangingIndentColumns("  1. Yes, proceed"), 5);
    assert.equal(hangingIndentColumns("─".repeat(120)), 0);
    assert.equal(hangingIndentColumns("      "), 0);
    assert.equal(hangingIndentColumns(" ".repeat(60) + "x"), MAX_HANGING_INDENT_COLUMNS);
  });

  it("single-session page wraps every terminal and never scrolls it sideways", () => {
    const zoom = readFileSync(new URL("../src/linear/LinearZoom.tsx", import.meta.url), "utf8");
    const terminals = [...zoom.matchAll(/<AnsiTerminal\n([\s\S]*?)\/>/g)];
    assert.ok(terminals.length >= 2);
    for (const m of terminals) assert.match(m[1], /^\s*wrap\b/, "every terminal soft-wraps");
    for (const m of zoom.matchAll(/className="([^"]*overflow[^"]*)"/g)) {
      if (/\boverflow-auto\b/.test(m[1])) assert.fail(`two-axis scroller found: ${m[1]}`);
    }
  });
});
