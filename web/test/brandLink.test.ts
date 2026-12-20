import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("logo Baton bấm về trang chính", () => {
  it("LinearShell: logo ở thanh di động và sidebar đều là link về /", () => {
    const s = src("src/linear/LinearShell.tsx");
    const links = s.match(/<Link\s+to="\/"[^>]*>\s*<Logo size=\{LOGO_SIZE\} \/>\s*<span className="ln-brand-name">Baton<\/span>\s*<\/Link>/g) ?? [];
    assert.equal(links.length, 2);
  });
});

describe("cỡ logo header chuẩn", () => {
  it("LOGO_SIZE = 32 và header không dùng cỡ số cứng", () => {
    assert.match(src("src/components/ui.tsx"), /export const LOGO_SIZE = 32;/);
    for (const f of ["src/linear/LinearShell.tsx"]) {
      assert.doesNotMatch(src(f), /<Logo size=\{\d+\}/, f);
    }
  });
});

describe("favicon Baton", () => {
  it("index.html trỏ tới favicon SVG và apple-touch-icon có thật trong public/", () => {
    const html = src("index.html");
    assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
    assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
    assert.ok(existsSync(new URL("../public/favicon.svg", import.meta.url)));
    assert.ok(existsSync(new URL("../public/apple-touch-icon.png", import.meta.url)));
  });
});
