// CLI tự gửi màu RGB tính cho nền đen. Trên nền sáng: thanh nền tối thành nền nhạt cùng sắc,
// chữ nhạt được làm đậm tới khi đủ đọc. light-dark() giữ nguyên màu gốc ở nền tối.
type Css = Record<string, string | number>;
type Rgb = [number, number, number];

const TERM_BG: Rgb = [251, 251, 252]; // --term-bg của nền sáng (theme.css)
const TERM_FG: Rgb = [37, 42, 54];
const NEUTRAL_BAR: Rgb = [233, 235, 240];
const MIN_CONTRAST = 4.5;
const DARK_BG = 0.2;

const parse = (v: unknown): Rgb | null => {
  const m = typeof v === "string" ? v.match(/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

const format = (c: Rgb) => `rgb(${c.join(", ")})`;

const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((n) => {
    const s = n / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export const contrast = (a: string, b: string) => ratio(parse(a)!, parse(b)!);

const readable = (fg: Rgb, bg: Rgb): Rgb => {
  let out = fg;
  for (let i = 0; i < 24 && ratio(out, bg) < MIN_CONTRAST; i++) out = out.map((n) => Math.floor(n * 0.85)) as Rgb;
  return out;
};

const paleBar = (c: Rgb): Rgb => {
  const max = Math.max(...c);
  if (max - Math.min(...c) <= 24) return NEUTRAL_BAR;
  return c.map((n) => Math.round(255 * 0.8 + ((n * 255) / max) * 0.2)) as Rgb;
};

const both = (light: string, dark: string) => `light-dark(${light}, ${dark})`;

export function themedSpanCss(css: Css | undefined): Css | undefined {
  if (!css) return css;
  const out: Css = { ...css };
  if (out.opacity !== undefined) out.opacity = `var(--term-dim, ${out.opacity})`;

  const bg = parse(css.backgroundColor);
  const greyBar = css.backgroundColor === "var(--term-ansi-0)" || css.backgroundColor === "var(--term-ansi-8)";
  let lightBg: Rgb | null = css.backgroundColor === undefined ? TERM_BG : null;
  if (greyBar) {
    lightBg = NEUTRAL_BAR;
    out.backgroundColor = both(format(NEUTRAL_BAR), String(css.backgroundColor));
  } else if (bg) {
    lightBg = luminance(bg) < DARK_BG ? paleBar(bg) : bg;
    if (lightBg !== bg) out.backgroundColor = both(format(lightBg), format(bg));
  }
  // A palette background (red, blue…) already has a matching light palette: leave its text alone.
  if (!lightBg) return out;

  const fg = parse(css.color);
  if (fg) {
    const dim = readable(fg, lightBg);
    if (dim !== fg) out.color = both(format(dim), format(fg));
  } else if (css.color === "var(--term-bg)" && ratio(TERM_BG, lightBg) < ratio(TERM_FG, lightBg)) {
    out.color = both("var(--term-fg)", "var(--term-bg)");
  }
  return out;
}
