import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { THEME_KEY, parsePref, resolveTheme } from "../src/lib/theme.ts";
import { contrast, themedSpanCss } from "../src/lib/ansiContrast.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("nền sáng tối", () => {
  it("mặc định theo máy; chọn tay thắng máy", () => {
    assert.equal(parsePref(null), "system");
    assert.equal(parsePref("sepia"), "system");
    assert.equal(resolveTheme("system", true), "dark");
    assert.equal(resolveTheme("system", false), "light");
    assert.equal(resolveTheme("light", true), "light");
    assert.equal(resolveTheme("dark", false), "dark");
  });

  it("đoạn đặt nền trong index.html cho cùng kết quả với resolveTheme", () => {
    const script = read("index.html").match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    for (const stored of [null, "system", "light", "dark"]) {
      for (const systemDark of [true, false]) {
        const root = { dataset: {} as Record<string, string>, style: {} as Record<string, string> };
        runInNewContext(script, {
          localStorage: { getItem: (k: string) => (k === THEME_KEY ? stored : null) },
          matchMedia: () => ({ matches: systemDark }),
          document: { documentElement: root },
        });
        assert.equal(root.dataset.theme, resolveTheme(parsePref(stored), systemDark), `${stored} ${systemDark}`);
        assert.equal(root.style.colorScheme, root.dataset.theme);
      }
    }
  });

  it("mọi biến màu có đủ giá trị tối và sáng", () => {
    const css = read("src/theme.css");
    const dark = css.slice(css.indexOf(":root {"), css.indexOf(':root[data-theme="light"]'));
    const light = css.slice(css.indexOf(':root[data-theme="light"]'));
    const names = [...dark.matchAll(/(--k-[\w-]+):/g)].map((m) => m[1]);
    assert.ok(names.length > 50);
    for (const n of names) assert.ok(light.includes(`${n}:`), n);
    const dir = new URL("../src/linear/", import.meta.url);
    for (const f of readdirSync(dir)) {
      const t = readFileSync(new URL(f, dir), "utf8");
      for (const m of t.matchAll(/var\((--k-[\w-]+)\)/g)) assert.ok(names.includes(m[1]), `${f}: ${m[1]}`);
      if (f.endsWith(".tsx")) assert.doesNotMatch(t, /#[0-9a-fA-F]{6}\b/, `${f} còn mã màu viết cứng`);
    }
  });
});

describe("nút gạt và màu agent", () => {
  it("nút gạt có ba lựa chọn, nằm cạnh chữ Baton ở cả thanh bên và thanh điện thoại", () => {
    const toggle = read("src/linear/ThemeToggle.tsx");
    for (const label of ["Theo máy", "Sáng", "Tối"]) assert.ok(toggle.includes(`"${label}"`), label);
    assert.match(toggle, /aria-pressed/);
    const shell = read("src/linear/LinearShell.tsx");
    assert.equal(shell.match(/<ThemeToggle \/>/g)?.length, 2);
  });

  it("mỗi agent một màu, chữ tên đủ đọc ở cả hai nền", () => {
    const css = read("src/theme.css");
    const cut = css.indexOf(':root[data-theme="light"]');
    const hex = (block: string, name: string) => {
      const m = block.match(new RegExp(`${name}: #([0-9a-f]{6});`));
      assert.ok(m, name);
      return `rgb(${[0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).join(", ")})`;
    };
    const linear = read("src/linear/linear.css");
    for (const agent of ["claude", "antigravity", "codex", "copilot"]) {
      assert.ok(linear.includes(`[data-agent="${agent}"]`), agent);
      assert.ok(contrast(hex(css.slice(0, cut), `--k-${agent}-ink`), "rgb(23, 24, 27)") >= 4.5, agent);
      assert.ok(contrast(hex(css.slice(cut), `--k-${agent}-ink`), "rgb(255, 255, 255)") >= 4.5, agent);
      hex(css.slice(0, cut), `--k-${agent}-bar`);
      hex(css.slice(cut), `--k-${agent}-bar`);
    }
  });
});

it("nút Cho nghỉ và Dọn phiên đã lưu trữ đủ tương phản trên cả hai nền", () => {
  const css = read("src/theme.css");
  const mailbox = read("src/linear/mailbox.css");
  const split = css.indexOf(':root[data-theme="light"]');
  for (const [selector, ink] of [
    [".ln-mail-thread .ln-btn.danger", "--k-bad-ink"],
    ['.ln-cleanup-trigger[data-has-archives="true"]', "--k-warn-ink"],
  ]) {
    const rule = mailbox.split(selector + " {")[1]?.split("}")[0] ?? "";
    assert.ok(rule.includes(`color: var(${ink})`), selector);
    for (const theme of [css.slice(0, split), css.slice(split)]) {
      const rgb = (name: string) => {
        const value = theme.match(new RegExp(`${name}: #([0-9a-f]{6});`))![1];
        return `rgb(${value.match(/../g)!.map(v => parseInt(v, 16)).join(", ")})`;
      };
      for (const surface of ["--k-surface", "--k-hover"]) {
        assert.ok(contrast(rgb(ink), rgb(surface)) >= 4.5, `${ink} / ${surface}`);
      }
    }
  }
});

describe("nền sáng đủ tương phản", () => {
  const css = read("src/theme.css");
  const light = css.slice(css.indexOf(':root[data-theme="light"]'));
  const hex = (name: string) => {
    const h = light.match(new RegExp(`${name}: #([0-9a-f]{6});`))![1];
    return `rgb(${[0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(", ")})`;
  };

  it("chữ phụ và chữ trạng thái đọc được trên thanh bên và trên nền thẻ", () => {
    for (const name of ["--k-mute-2", "--k-good", "--bt-mute2", "--bt-ok"]) {
      assert.ok(contrast(hex(name), hex("--k-side")) >= 4.5, name);
    }
    assert.ok(contrast(hex("--k-good"), "rgb(224, 238, 228)") >= 4.5, "nhãn xanh trên nền xanh nhạt");
  });

  it("nút nền đặc giữ chữ trắng, ô chữ cái agent dùng màu chữ đậm", () => {
    assert.match(light, /button\.bg-bt-accent[^{]*\{\s*color: #ffffff;/);
    assert.match(read("src/components/ui.tsx"), /var\(--k-\$\{[^}]+\}-ink\)/);
  });
});

describe("terminal trên nền sáng", () => {
  const pair = (v: unknown) => {
    const m = String(v).match(/^light-dark\((rgb\([^)]*\)|#\w+|var\([^)]*\)), (.*)\)$/);
    assert.ok(m, String(v));
    return { light: m[1], dark: m[2] };
  };

  it("chữ RGB nhạt được làm đậm ở nền sáng, nền tối giữ nguyên", () => {
    const out = themedSpanCss({ color: "rgb(205, 214, 244)" })!;
    const c = pair(out.color);
    assert.equal(c.dark, "rgb(205, 214, 244)");
    assert.ok(contrast(c.light, "rgb(251, 251, 252)") >= 4.5, c.light);
  });

  it("thanh nền tối thành nền nhạt cùng sắc, chữ trên nó vẫn đọc được", () => {
    const out = themedSpanCss({ color: "rgb(230, 230, 230)", backgroundColor: "rgb(33, 74, 43)" })!;
    const bg = pair(out.backgroundColor);
    const fg = pair(out.color);
    assert.equal(bg.dark, "rgb(33, 74, 43)");
    const [r, g, b] = bg.light.match(/\d+/g)!.map(Number);
    assert.ok(g > r && g > b, "giữ sắc xanh của dòng thêm");
    assert.ok(contrast(fg.light, bg.light) >= 4.5);
  });

  it("nền ANSI 0 và chữ đảo màu không bị chìm", () => {
    assert.match(String(themedSpanCss({ backgroundColor: "var(--term-ansi-0)" })!.backgroundColor), /^light-dark\(/);
    const inv = themedSpanCss({ color: "var(--term-bg)", backgroundColor: "rgb(20, 20, 20)" })!;
    assert.equal(inv.color, "light-dark(var(--term-fg), var(--term-bg))");
  });

  it("màu bảng 16 và span không màu giữ nguyên", () => {
    assert.deepEqual(themedSpanCss({ color: "var(--term-ansi-2)", fontWeight: 700 }), { color: "var(--term-ansi-2)", fontWeight: 700 });
    assert.equal(themedSpanCss(undefined), undefined);
    assert.equal(themedSpanCss({ opacity: 0.65 })!.opacity, "var(--term-dim, 0.65)");
  });
});
