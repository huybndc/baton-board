import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { retireAsk } from "../src/lib/retireAsk.ts";

describe("retireAsk: câu hỏi lại trước khi cho nhạc trưởng nghỉ", () => {
  it("nhạc trưởng chạy trong Baton: nói phiên đóng, kế hoạch cất, N phiên con sang Việc lẻ", () => {
    const a = retireAsk(true, 5);
    assert.equal(a.title, "Cho nhạc trưởng nghỉ?");
    assert.equal(a.body, "Phiên nhạc trưởng đóng lại, kế hoạch cất đi. 4 phiên con vẫn chạy và chuyển sang Việc lẻ.");
  });
  it("không có phiên con thì bỏ vế phiên con", () => {
    assert.equal(retireAsk(true, 1).body, "Phiên nhạc trưởng đóng lại, kế hoạch cất đi.");
  });
  it("nhạc trưởng chạy ngoài Baton: chỉ gỡ khỏi bảng", () => {
    const a = retireAsk(false, 3);
    assert.equal(a.title, "Gỡ nhạc trưởng khỏi bảng?");
    assert.equal(a.body, "Kế hoạch cất đi, lấy lại được.");
  });
});
