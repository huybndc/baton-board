export const DEFAULT_MIN_FONT_SIZE = 9;
export const DEFAULT_MAX_FONT_SIZE = 13;
export const DEFAULT_CHAR_WIDTH_RATIO = 0.6;
/** Single-session page: shrink no further than this, and only when it removes horizontal scroll. */
export const ZOOM_MIN_FONT_SIZE = 13;

export interface FitFontSizeInput {
  containerWidthPx: number;
  columns: number;
  maxFontSize: number;
  minFontSize?: number;
  charWidthRatio?: number;
  horizontalInsetPx?: number;
  /** When even `minFontSize` overflows, stay at `maxFontSize` since shrinking would not help. */
  keepSizeOnOverflow?: boolean;
}

export interface FitFontSizeResult {
  fontSize: number;
  columns: number;
  overflowX: boolean;
}

function isCombiningCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200d
  );
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x1f300
  );
}

/**
 * Measures the display column width of a single plain-text terminal line.
 * Trailing spaces are trimmed so blank tmux padding does not shrink short lines unnecessarily.
 */
export function lineDisplayColumns(text: string): number {
  const trimmed = text.replace(/[ \t]+$/, "");
  if (!trimmed) return 0;

  let cols = 0;
  for (const ch of trimmed) {
    if (ch === "\t") {
      cols += 4;
      continue;
    }
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 32 || cp === 127 || isCombiningCodePoint(cp)) continue;
    cols += isWideCodePoint(cp) ? 2 : 1;
  }
  return cols;
}

/**
 * Measures the widest visible line across a set of terminal lines.
 */
export function measureScreenColumns(lines: readonly (string | { text: string })[]): number {
  let max = 0;
  for (const line of lines) {
    const text = typeof line === "string" ? line : line.text;
    const cols = lineDisplayColumns(text);
    if (cols > max) max = cols;
  }
  return max;
}

/**
 * Pure font-size fitter for terminal cards.
 * - Never scales above `maxFontSize` (Settings terminal size).
 * - Scales down to fit `columns` inside `containerWidthPx`.
 * - Stops at `minFontSize` floor and reports `overflowX: true` so the card enables horizontal scroll.
 *   With `keepSizeOnOverflow`, an overflowing screen keeps `maxFontSize` instead.
 */
export function computeFitFontSize(input: FitFontSizeInput): FitFontSizeResult {
  const minFontSize = Number.isFinite(input.minFontSize) && (input.minFontSize ?? 0) > 0
    ? (input.minFontSize as number)
    : DEFAULT_MIN_FONT_SIZE;
  const maxBase = Number.isFinite(input.maxFontSize) && input.maxFontSize > 0
    ? input.maxFontSize
    : DEFAULT_MAX_FONT_SIZE;
  const maxFontSize = Math.max(minFontSize, maxBase);
  const ratio =
    Number.isFinite(input.charWidthRatio) && (input.charWidthRatio ?? 0) > 0
      ? (input.charWidthRatio as number)
      : DEFAULT_CHAR_WIDTH_RATIO;
  const inset = Number.isFinite(input.horizontalInsetPx) && (input.horizontalInsetPx ?? 0) > 0
    ? (input.horizontalInsetPx as number)
    : 0;

  const columns = Number.isFinite(input.columns) && input.columns > 0 ? Math.ceil(input.columns) : 0;
  const avail = Number.isFinite(input.containerWidthPx) ? input.containerWidthPx - inset : 0;

  if (avail <= 0 || columns <= 0) {
    return { fontSize: maxFontSize, columns, overflowX: false };
  }

  const raw = avail / (columns * ratio);
  if (raw >= maxFontSize) {
    return { fontSize: maxFontSize, columns, overflowX: false };
  }

  if (raw < minFontSize) {
    return { fontSize: input.keepSizeOnOverflow ? maxFontSize : minFontSize, columns, overflowX: true };
  }

  // Round down to 0.1px so sub-pixel rounding does not trigger a 1px horizontal overflow.
  const fitted = Math.max(minFontSize, Math.floor(raw * 10) / 10);
  return { fontSize: fitted, columns, overflowX: false };
}

/**
 * Measures the monospace character width-to-fontSize ratio in the browser,
 * falling back to DEFAULT_CHAR_WIDTH_RATIO in non-DOM environments.
 */
export function measureMonoCharRatio(fontFamily: string): number {
  try {
    if (typeof document === "undefined") return DEFAULT_CHAR_WIDTH_RATIO;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return DEFAULT_CHAR_WIDTH_RATIO;
    const sampleSize = 100;
    ctx.font = `${sampleSize}px ${fontFamily}`;
    const sample = "MMMMMMMMMM";
    const width = ctx.measureText(sample).width;
    const ratio = width / (sample.length * sampleSize);
    if (Number.isFinite(ratio) && ratio >= 0.4 && ratio <= 0.85) {
      return ratio;
    }
    return DEFAULT_CHAR_WIDTH_RATIO;
  } catch {
    return DEFAULT_CHAR_WIDTH_RATIO;
  }
}

/** Hanging indents wider than this stop helping and only squeeze the wrapped text. */
export const MAX_HANGING_INDENT_COLUMNS = 24;

const HANGING_PREFIX = /^[ \t]*(?:(?:[│┃║|⎿└├╰●○◆◇•▪▸▶›»>*+\-✓✔✗✘⏺]|\d{1,3}[.)])[ \t]+)?/u;

/**
 * Columns a wrapped terminal line should hang its continuation rows by, so indented
 * blocks, bullets (`● `, `⎿ `, `1. `) and box borders (`│ `) stay readable after soft wrap.
 */
export function hangingIndentColumns(text: string): number {
  const prefix = HANGING_PREFIX.exec(text)?.[0] ?? "";
  if (!prefix || prefix.length >= text.replace(/[ \t]+$/, "").length) return 0;
  return Math.min(lineDisplayColumns(`${prefix}x`) - 1, MAX_HANGING_INDENT_COLUMNS);
}

/** Classes for the terminal surface: soft-wrap fills the width, no-wrap grows to the widest line. */
export function terminalSurfaceLayout(wrap: boolean): { surface: string; line: string } {
  return wrap
    ? { surface: "w-full min-w-0", line: "whitespace-pre-wrap [overflow-wrap:anywhere]" }
    : { surface: "min-w-full w-max", line: "whitespace-pre" };
}
