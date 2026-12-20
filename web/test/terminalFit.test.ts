import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CHAR_WIDTH_RATIO,
  DEFAULT_MIN_FONT_SIZE,
  computeFitFontSize,
  lineDisplayColumns,
  measureScreenColumns,
} from "../src/lib/terminalFit.ts";

describe("terminalFit", () => {
  it("measures plain ASCII and trims trailing whitespace padding", () => {
    assert.equal(lineDisplayColumns(""), 0);
    assert.equal(lineDisplayColumns("   "), 0);
    assert.equal(lineDisplayColumns("hello world   "), 11);
    assert.equal(lineDisplayColumns("─".repeat(200)), 200);
  });

  it("handles Vietnamese diacritics, combining marks, and wide CJK/emoji characters", () => {
    // Precomposed Vietnamese characters occupy 1 column each
    assert.equal(lineDisplayColumns("Đang chạy"), 9);
    // NFD combining acute mark should occupy 0 columns
    assert.equal(lineDisplayColumns("a\u0301b"), 2);
    // Wide CJK characters occupy 2 columns each
    assert.equal(lineDisplayColumns("日本語"), 6);
  });

  it("measures the widest line across string or AnsiLine arrays", () => {
    assert.equal(measureScreenColumns([]), 0);
    assert.equal(
      measureScreenColumns([
        { text: "short" },
        { text: "─".repeat(120) + "    " },
        { text: "medium line" },
      ]),
      120,
    );
  });

  it("keeps maxFontSize when terminal lines already fit comfortably", () => {
    const res = computeFitFontSize({
      containerWidthPx: 600,
      columns: 60,
      maxFontSize: 13,
      minFontSize: 9,
      charWidthRatio: 0.6,
    });
    assert.equal(res.fontSize, 13);
    assert.equal(res.overflowX, false);
    assert.equal(res.columns, 60);
  });

  it("shrinks font size smoothly to fit medium-wide tmux screens without horizontal scroll", () => {
    // 600 / (100 * 0.6) = 10.0px
    const res = computeFitFontSize({
      containerWidthPx: 600,
      columns: 100,
      maxFontSize: 13,
      minFontSize: 9,
      charWidthRatio: 0.6,
    });
    assert.equal(res.fontSize, 10);
    assert.equal(res.overflowX, false);

    // 520 / (90 * 0.6) = 9.6296 -> floored to 9.6px
    const res2 = computeFitFontSize({
      containerWidthPx: 520,
      columns: 90,
      maxFontSize: 13,
      minFontSize: 9,
      charWidthRatio: 0.6,
    });
    assert.equal(res2.fontSize, 9.6);
    assert.equal(res2.overflowX, false);
  });

  it("clamps at minimum floor and enables horizontal overflow for 200+ column tmux screens", () => {
    const res = computeFitFontSize({
      containerWidthPx: 540,
      columns: 200,
      maxFontSize: 13,
      minFontSize: DEFAULT_MIN_FONT_SIZE,
      charWidthRatio: DEFAULT_CHAR_WIDTH_RATIO,
    });
    assert.equal(res.fontSize, DEFAULT_MIN_FONT_SIZE);
    assert.equal(res.overflowX, true);
    assert.equal(res.columns, 200);
  });

  it("accounts for horizontalInsetPx and handles degenerate/zero inputs safely", () => {
    const withInset = computeFitFontSize({
      containerWidthPx: 624,
      horizontalInsetPx: 24,
      columns: 100,
      maxFontSize: 13,
      minFontSize: 9,
      charWidthRatio: 0.6,
    });
    assert.equal(withInset.fontSize, 10);
    assert.equal(withInset.overflowX, false);

    const zeroWidth = computeFitFontSize({
      containerWidthPx: 0,
      columns: 200,
      maxFontSize: 14,
    });
    assert.equal(zeroWidth.fontSize, 14);
    assert.equal(zeroWidth.overflowX, false);

    const emptyCols = computeFitFontSize({
      containerWidthPx: 500,
      columns: 0,
      maxFontSize: 15,
    });
    assert.equal(emptyCols.fontSize, 15);
    assert.equal(emptyCols.overflowX, false);
  });

  it("shrinks to the 13px floor only when that removes horizontal scroll", () => {
    const base = { columns: 200, maxFontSize: 14, minFontSize: 13, charWidthRatio: 0.55, keepSizeOnOverflow: true };
    assert.deepEqual(computeFitFontSize({ ...base, containerWidthPx: 1600 }), { fontSize: 14, columns: 200, overflowX: false });
    assert.deepEqual(computeFitFontSize({ ...base, containerWidthPx: 1490 }), { fontSize: 13.5, columns: 200, overflowX: false });
    assert.deepEqual(computeFitFontSize({ ...base, containerWidthPx: 1062 }), { fontSize: 14, columns: 200, overflowX: true });
  });
});
