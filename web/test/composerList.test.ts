import assert from "node:assert/strict";
import { test } from "node:test";
import { bulletInput, bulletEnter, handlesEnter, messageText } from "../src/lib/composerList.ts";
test("list markers respect the caret, selection and Vietnamese composition", () => {
  assert.deepEqual(bulletInput("x\n- y",4,4,false), {value:"x\n• y",caret:4});
  assert.equal(bulletInput("x- ",3,3,false),null);
  assert.equal(bulletInput("- ",2,2,true),null);
  assert.equal(bulletInput("- x",2,3,false),null);
});
test("Enter continues a list, and a final empty item or a modifier sends once", () => {
  assert.deepEqual(bulletEnter("• Một",5,5,false), {value:"• Một\n• ",caret:8});
  assert.equal(bulletEnter("• Một\n• ",8,8,false),null);
  assert.equal(bulletEnter("• Một",5,5,true),null);
  assert.equal(bulletEnter("Chữ",3,3,false),null);
  assert.equal(messageText("• Một\n• "),"• Một");
});

test("Shift+Enter and an Enter committing IME stay with the textarea", () => {
  assert.equal(handlesEnter("Enter", false, false, 13), true);
  assert.equal(handlesEnter("Enter", true, false, 13), false);
  assert.equal(handlesEnter("Enter", false, true, 13), false);
  assert.equal(handlesEnter("Enter", false, false, 229), false);
  assert.equal(handlesEnter("a", false, false, 65), false);
});
