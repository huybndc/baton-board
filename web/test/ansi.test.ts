import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ansi256Color, parseAnsi, resolveSpanCss, trimTrailingEmptyAnsiLines } from "../src/lib/ansi.ts";

describe("parseAnsi", () => {
  it("parses plain text and preserves line breaks", () => {
    const lines = parseAnsi("hello\r\nworld\n");
    assert.equal(lines.length, 3);
    assert.equal(lines[0].text, "hello");
    assert.equal(lines[1].text, "world");
    assert.equal(lines[2].text, "");
  });

  it("parses standard 16-color foreground/background and bold/dim/italic/underline/strike", () => {
    const lines = parseAnsi("\x1b[1;32;41mOK\x1b[0m \x1b[2;3;4;9;94mBright\x1b[22;39mPlain");
    assert.equal(lines.length, 1);
    assert.equal(lines[0].text, "OK BrightPlain");
    assert.equal(lines[0].spans.length, 4);

    assert.deepEqual(lines[0].spans[0], {
      text: "OK",
      style: { bold: true, fg: "var(--term-ansi-2)", bg: "var(--term-ansi-1)" },
    });
    assert.deepEqual(lines[0].spans[1], {
      text: " ",
      style: {},
    });
    assert.deepEqual(lines[0].spans[2], {
      text: "Bright",
      style: { dim: true, italic: true, underline: true, strike: true, fg: "var(--term-ansi-12)" },
    });
    assert.deepEqual(lines[0].spans[3], {
      text: "Plain",
      style: { italic: true, underline: true, strike: true },
    });
  });

  it("parses 256-color fg/bg (0-15 theme vars, 16-231 cube, 232-255 grayscale)", () => {
    assert.equal(ansi256Color(9), "var(--term-ansi-9)");
    assert.equal(ansi256Color(196), "rgb(255, 0, 0)");
    assert.equal(ansi256Color(232), "rgb(8, 8, 8)");
    assert.equal(ansi256Color(255), "rgb(238, 238, 238)");

    const lines = parseAnsi("\x1b[38;5;208;48;5;236mOrange\x1b[39;49m!");
    assert.equal(lines[0].spans[0].style.fg, "rgb(255, 135, 0)");
    assert.equal(lines[0].spans[0].style.bg, "rgb(48, 48, 48)");
    assert.deepEqual(lines[0].spans[1], { text: "!", style: {} });
  });

  it("parses 24-bit TrueColor with both semicolon and colon formats", () => {
    const lines = parseAnsi("\x1b[38;2;77;170;252;48;2;22;24;29mBaton\x1b[0m \x1b[38:2::255:128:0mColon\x1b[0m");
    assert.equal(lines[0].spans[0].text, "Baton");
    assert.equal(lines[0].spans[0].style.fg, "rgb(77, 170, 252)");
    assert.equal(lines[0].spans[0].style.bg, "rgb(22, 24, 29)");
    assert.equal(lines[0].spans[2].text, "Colon");
    assert.equal(lines[0].spans[2].style.fg, "rgb(255, 128, 0)");
  });

  it("carries active SGR style across newlines", () => {
    const lines = parseAnsi("\x1b[32mline1\nline2\x1b[0m\nline3");
    assert.equal(lines[0].spans[0].style.fg, "var(--term-ansi-2)");
    assert.equal(lines[1].spans[0].style.fg, "var(--term-ansi-2)");
    assert.deepEqual(lines[2].spans[0].style, {});
  });

  it("handles inverse video in resolveSpanCss", () => {
    const css = resolveSpanCss({ inverse: true, fg: "rgb(10, 20, 30)" });
    assert.deepEqual(css, {
      color: "var(--term-bg)",
      backgroundColor: "rgb(10, 20, 30)",
    });
  });

  it("strips non-SGR CSI and OSC sequences cleanly", () => {
    const lines = parseAnsi("\x1b]0;Window Title\x07\x1b[?25l\x1b[2K\x1b[36mClean\x1b[0m\x1b[?25h");
    assert.equal(lines[0].text, "Clean");
    assert.equal(lines[0].spans[0].style.fg, "var(--term-ansi-6)");
  });

  it("trims trailing empty lines without dropping content", () => {
    const trimmed = trimTrailingEmptyAnsiLines(parseAnsi("a\n\nb\n  \n\n"));
    assert.equal(trimmed.length, 3);
    assert.equal(trimmed[2].text, "b");
  });
});
