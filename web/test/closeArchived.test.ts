import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

describe("ngăn lưu trữ: nút đóng hẳn chỉ đóng phiên đã lưu trữ", () => {
  it("nút gọi closeArchived, không gọi dọn phiên trên bảng", () => {
    const handler = /onCloseAll=\{async \(\) => \{([\s\S]*?)\}\}/.exec(read("linear/LinearSessions.tsx"))?.[1] ?? "";
    assert.match(handler, /closeArchived\(\)/);
    assert.doesNotMatch(handler, /cleanupIdle/);
  });
  it("closeArchived gọi route riêng cho phiên lưu trữ", () => {
    assert.match(read("lib/batonApi.ts"), /"\/api\/sessions\/archived\/close"/);
    assert.match(read("lib/liveStore.tsx"), /await closeArchivedSessionsApi\(\)/);
  });
  it("nút Xác nhận và Huỷ trong hộp xác nhận không xuống dòng tràn khỏi nút", () => {
    const src = read("components/SessionCleanupMenu.tsx");
    const confirmBlock = /\{confirmClose \? \(([\s\S]*?)\) : \(/.exec(src)?.[1] ?? "";
    assert.ok(confirmBlock.length > 0, "phải có khối confirmClose");
    assert.match(confirmBlock, /shrink-0/, "nhóm nút xác nhận phải có shrink-0");
    const buttons = [...confirmBlock.matchAll(/<button[\s\S]*?<\/button>/g)].map((m) => m[0]);
    assert.equal(buttons.length, 2, "phải có 2 nút Xác nhận và Huỷ");
    for (const btn of buttons) {
      assert.match(btn, /whitespace-nowrap/, "nút xác nhận không được xuống dòng chữ");
    }
  });
});

describe("ô tự lưu trữ phiên con", () => {
  it("ghi rõ phiên được giữ và tên ô chọn", () => {
    const menu = read("components/SessionCleanupMenu.tsx");
    assert.ok(menu.includes(">Tự lưu trữ phiên con</span>"));
    assert.ok(menu.includes('aria-label="Tự lưu trữ phiên con"'));
    assert.ok(menu.includes("Giữ nhạc trưởng và phiên bạn mở"));
  });

  it("chỉ có sẵn hai lựa chọn Tắt và 90 phút", () => {
    const menu = read("components/SessionCleanupMenu.tsx");
    const presets = [...menu.matchAll(/value: "([^"]*)", label: "([^"]*)"/g)];
    assert.deepEqual(presets.map(([, value, label]) => [value, label]), [
      ["", "Tắt"],
      ["90", "90 phút"],
    ]);
  });

  it("dữ liệu mẫu chọn 90 phút", () => {
    assert.ok(read("lib/liveStore.tsx").includes("setDemoAutoArchive] = useState<number | null>(90)"));
  });
});
