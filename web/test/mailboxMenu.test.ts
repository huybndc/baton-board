import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mailboxMenu } from "../src/lib/mailboxMenu.ts";

test("list details return to the reader, even when the target is unopened", () => {
  for (const reading of [null, "B"]) {
    for (const target of ["A", "C"]) {
      const [quick, detail] = mailboxMenu("list", target, ["B", "A"], reading);
      assert.equal(quick.label, target === "A" ? "Chuyển đến tab" : "Mở tab xem nhanh");
      assert.deepEqual(detail, { label: "Mở chi tiết", action: "detail", returnTab: reading });
    }
  }
});
test("tab menu details return to the clicked tab and the last child cannot close others", () => {
  const [detail, , others] = mailboxMenu("tab", "A", ["B", "A"], "B");
  assert.deepEqual(detail, { label: "Mở chi tiết", action: "detail", returnTab: "A" });
  assert.equal(others.disabled, false);
  assert.equal(mailboxMenu("tab", "A", ["A"], "A")[2].disabled, true);
});
