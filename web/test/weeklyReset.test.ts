import { test } from "node:test";
import assert from "node:assert/strict";
import { resetText, resetSourceText } from "../src/lib/weeklyReset.ts";
test("reset display uses KST regardless of machine timezone", () => {
  const now = Date.parse("2026-12-08T07:45Z");
  assert.equal(resetText("2026-12-10T07:45Z", now), "reset thứ 5 16:45 (còn 2 ngày)");
  assert.equal(resetText("2026-12-10T15:00Z", now), "reset thứ 6 00:00 (còn 2 ngày)");
  assert.match(resetText("2026-12-08T08:15Z", now), /còn 1 giờ/);
  assert.match(resetText("2026-12-09T07:44Z", now), /còn 24 giờ/);
  assert.match(resetText("2026-12-07T07:45Z", now), /chờ cập nhật/);
  assert.equal(resetText("bad", now), "chưa có lịch reset");
  assert.match(resetSourceText("estimated"), /Ước tính/);
  assert.equal(resetSourceText("table"), "Bảng");
});
