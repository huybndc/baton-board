import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sources(p) : /\.(tsx?|css)$/.test(name) ? [p] : [];
  });
}

describe("giao diện cũ đã gỡ hẳn", () => {
  it("không còn file của giao diện cũ và nút chuyển", () => {
    for (const f of [
      "src/pages/Sessions.tsx",
      "src/pages/Zoom.tsx",
      "src/pages/Settings.tsx",
      "src/components/Shell.tsx",
      "src/components/AccountPicker.tsx",
      "src/linear/UiModeCard.tsx",
      "src/lib/uiMode.tsx",
      "src/lib/uiUsage.ts",
    ]) {
      assert.ok(!existsSync(join(root, f)), f);
    }
  });

  it("mã nguồn không còn tham chiếu hay chữ nhắc hai giao diện", () => {
    const banned = /useUiMode|UiModeProvider|UiModeCard|uiMode|uiUsage|trackAction|components\/Shell|pages\/(Sessions|Zoom|Settings)"|ui=current|Giao diện (mới|hiện tại|cũ)|ln-brand-pill/;
    for (const f of sources(join(root, "src"))) {
      const hit = readFileSync(f, "utf8").match(banned);
      assert.equal(hit, null, `${f.slice(root.length)}: ${hit?.[0]}`);
    }
  });

  it("điện thoại: thanh phím xuống dòng", () => {
    const css = readFileSync(join(root, "src/linear/linear.css"), "utf8");
    assert.match(css, /\.ln-key-bar\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.doesNotMatch(css, /\.ln-key-bar\s*\{[^}]*flex-wrap:\s*nowrap/);
  });
});

describe("tab Bàn giao và Brainstorm đã gỡ (Huy 4-12: chưa dùng lần nào)", () => {
  it("không còn trang, route, link hay dữ liệu mẫu của hai tab", () => {
    for (const f of ["src/pages/Handoff.tsx", "src/pages/Brainstorm.tsx"]) assert.ok(!existsSync(join(root, f)), f);
    for (const f of sources(join(root, "src"))) {
      const text = readFileSync(f, "utf8");
      for (const bad of ['"/handoff"', '"/brainstorm"', "pages/Handoff", "pages/Brainstorm", "brainstormDraft", "brainstormCritique", "handoffDraft", "appendSpec"]) {
        assert.ok(!text.includes(bad), `${f} còn ${bad}`);
      }
    }
  });
});

describe("màn điều phối và chữ hiển thị", () => {
  it("chỉ còn màn điều phối chung", () => {
    assert.ok(!existsSync(join(root, "src/linear/MindMapView.tsx")));
    for (const f of sources(join(root, "src"))) {
      assert.doesNotMatch(readFileSync(f, "utf8"), /MindMapView|HeadBandsGrid|ln-sess-(?:grid|card)|sessions\.view|Sơ đồ|Lưới thẻ/iu, f);
    }
  });
  it("web và nhãn core dùng dấu gạch ngang giữa các cụm", () => {
    for (const dir of ["src", "../core/src"]) {
      for (const f of sources(join(root, dir))) assert.ok(!readFileSync(f, "utf8").includes("\u00b7"), f);
    }
  });
});
