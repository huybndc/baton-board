export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface AnsiSpan {
  text: string;
  style: AnsiStyle;
}

export interface AnsiLine {
  text: string;
  spans: AnsiSpan[];
}

// CSI sequences (\x1b[...), OSC sequences (\x1b]...\x07 or \x1b\\), or 2-char ESC sequences.
// eslint-disable-next-line no-control-regex
const ESC_TOKEN_RE = /\x1B(?:\[([0-?]*[ -/]*)([@-~])|\][^\x07\x1B]*(?:\x07|\x1B\\)|[@-Z\\-_])/g;

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

export function ansi16Color(index: number): string {
  const clamped = Math.max(0, Math.min(15, Math.floor(index)));
  return `var(--term-ansi-${clamped})`;
}

export function ansi256Color(index: number): string {
  const n = Math.floor(index);
  if (!Number.isFinite(n) || n < 0 || n > 255) return ansi16Color(7);
  if (n < 16) return ansi16Color(n);
  if (n < 232) {
    const offset = n - 16;
    const r = CUBE_LEVELS[Math.floor(offset / 36)];
    const g = CUBE_LEVELS[Math.floor((offset % 36) / 6)];
    const b = CUBE_LEVELS[offset % 6];
    return `rgb(${r}, ${g}, ${b})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${gray}, ${gray}, ${gray})`;
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.floor(n)));
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.dim) === Boolean(b.dim) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.inverse) === Boolean(b.inverse) &&
    Boolean(a.strike) === Boolean(b.strike)
  );
}

function cloneStyle(s: AnsiStyle): AnsiStyle {
  const out: AnsiStyle = {};
  if (s.fg !== undefined) out.fg = s.fg;
  if (s.bg !== undefined) out.bg = s.bg;
  if (s.bold) out.bold = true;
  if (s.dim) out.dim = true;
  if (s.italic) out.italic = true;
  if (s.underline) out.underline = true;
  if (s.inverse) out.inverse = true;
  if (s.strike) out.strike = true;
  return out;
}

function parseColorSubparams(sub: string[]): string | undefined {
  // Colon-separated ITU T.416 forms:
  // 38:5:N  or  38:2:R:G:B  or  38:2:colorspace:R:G:B
  const mode = Number(sub[1]);
  if (mode === 5 && sub.length >= 3) {
    const idx = Number(sub[2]);
    if (Number.isFinite(idx)) return ansi256Color(idx);
  }
  if (mode === 2) {
    if (sub.length >= 6) {
      return `rgb(${clampByte(Number(sub[3]))}, ${clampByte(Number(sub[4]))}, ${clampByte(Number(sub[5]))})`;
    }
    if (sub.length >= 5) {
      return `rgb(${clampByte(Number(sub[2]))}, ${clampByte(Number(sub[3]))}, ${clampByte(Number(sub[4]))})`;
    }
  }
  return undefined;
}

function applySgr(style: AnsiStyle, rawParams: string): AnsiStyle {
  const next = cloneStyle(style);
  const parts = rawParams === "" ? ["0"] : rawParams.split(";");

  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (token.includes(":")) {
      const sub = token.split(":");
      const head = Number(sub[0]);
      if (head === 38 || head === 48) {
        const color = parseColorSubparams(sub);
        if (color) {
          if (head === 38) next.fg = color;
          else next.bg = color;
        }
      }
      continue;
    }

    const code = token === "" ? 0 : Number(token);
    if (!Number.isFinite(code)) continue;

    if (code === 0) {
      delete next.fg;
      delete next.bg;
      delete next.bold;
      delete next.dim;
      delete next.italic;
      delete next.underline;
      delete next.inverse;
      delete next.strike;
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 7) {
      next.inverse = true;
    } else if (code === 9) {
      next.strike = true;
    } else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) {
      delete next.italic;
    } else if (code === 24) {
      delete next.underline;
    } else if (code === 27) {
      delete next.inverse;
    } else if (code === 29) {
      delete next.strike;
    } else if (code >= 30 && code <= 37) {
      next.fg = ansi16Color(code - 30);
    } else if (code === 39) {
      delete next.fg;
    } else if (code >= 40 && code <= 47) {
      next.bg = ansi16Color(code - 40);
    } else if (code === 49) {
      delete next.bg;
    } else if (code >= 90 && code <= 97) {
      next.fg = ansi16Color(code - 90 + 8);
    } else if (code >= 100 && code <= 107) {
      next.bg = ansi16Color(code - 100 + 8);
    } else if (code === 38 || code === 48) {
      const mode = Number(parts[i + 1]);
      if (mode === 5 && i + 2 < parts.length) {
        const idx = Number(parts[i + 2]);
        if (Number.isFinite(idx)) {
          const color = ansi256Color(idx);
          if (code === 38) next.fg = color;
          else next.bg = color;
        }
        i += 2;
      } else if (mode === 2 && i + 4 < parts.length) {
        const r = clampByte(Number(parts[i + 2]));
        const g = clampByte(Number(parts[i + 3]));
        const b = clampByte(Number(parts[i + 4]));
        const color = `rgb(${r}, ${g}, ${b})`;
        if (code === 38) next.fg = color;
        else next.bg = color;
        i += 4;
      }
    }
  }

  return next;
}

export function parseAnsi(raw: string): AnsiLine[] {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "");
  const lines: AnsiLine[] = [{ text: "", spans: [] }];
  let currentStyle: AnsiStyle = {};

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const segments = chunk.split("\n");
    for (let s = 0; s < segments.length; s++) {
      if (s > 0) lines.push({ text: "", spans: [] });
      const part = segments[s];
      if (!part) continue;
      const line = lines[lines.length - 1];
      line.text += part;
      const prev = line.spans[line.spans.length - 1];
      if (prev && sameStyle(prev.style, currentStyle)) {
        prev.text += part;
      } else {
        line.spans.push({ text: part, style: cloneStyle(currentStyle) });
      }
    }
  };

  ESC_TOKEN_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ESC_TOKEN_RE.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      pushText(normalized.slice(lastIndex, match.index));
    }
    const csiParams = match[1];
    const csiFinal = match[2];
    if (csiFinal === "m") {
      currentStyle = applySgr(currentStyle, csiParams ?? "");
    }
    lastIndex = ESC_TOKEN_RE.lastIndex;
  }

  if (lastIndex < normalized.length) {
    pushText(normalized.slice(lastIndex));
  }

  return lines;
}

export function trimTrailingEmptyAnsiLines(lines: AnsiLine[]): AnsiLine[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1].text.trim() === "") {
    end -= 1;
  }
  return lines.slice(0, end);
}

export function resolveSpanCss(style: AnsiStyle): Record<string, string | number> | undefined {
  const fg = style.inverse ? (style.bg ?? "var(--term-bg)") : style.fg;
  const bg = style.inverse ? (style.fg ?? "var(--term-fg)") : style.bg;
  const css: Record<string, string | number> = {};

  if (fg) css.color = fg;
  if (bg) css.backgroundColor = bg;
  if (style.bold) css.fontWeight = 700;
  if (style.dim) css.opacity = 0.65;
  if (style.italic) css.fontStyle = "italic";

  if (style.underline && style.strike) css.textDecoration = "underline line-through";
  else if (style.underline) css.textDecoration = "underline";
  else if (style.strike) css.textDecoration = "line-through";

  return Object.keys(css).length > 0 ? css : undefined;
}
