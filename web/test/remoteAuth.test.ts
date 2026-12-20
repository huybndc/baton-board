import assert from "node:assert/strict";
import { test } from "node:test";
import { formProblem, mmss, needsLogin, newPasswordProblem } from "../src/lib/remoteAuth.ts";

test("mmss: đếm ngược khoá", () => {
  assert.equal(mmss(58), "0:58");
  assert.equal(mmss(60), "1:00");
  assert.equal(mmss(899.2), "15:00");
  assert.equal(mmss(-3), "0:00");
});

test("newPasswordProblem: không đòi độ dài, chỉ cần có chữ và khớp", () => {
  assert.equal(newPasswordProblem("", ""), "Chưa gõ mật khẩu.");
  assert.equal(newPasswordProblem("abc", "abc"), null);
  assert.equal(newPasswordProblem("mat-khau-dai", "mat-khau-dak"), "Hai lần gõ chưa khớp.");
  assert.equal(newPasswordProblem("mat-khau-dai", "mat-khau-dai"), null);
});

test("formProblem: ô nhập lại bắt buộc, bấm lưu luôn có lời báo", () => {
  assert.equal(formProblem({ pw: "abc", again: "", needCurrent: false, current: "" }), "Gõ lại mật khẩu mới vào ô Nhập lại.");
  assert.equal(formProblem({ pw: "abc", again: "abd", needCurrent: false, current: "" }), "Hai lần gõ chưa khớp.");
  assert.equal(formProblem({ pw: "", again: "", needCurrent: false, current: "" }), "Chưa gõ mật khẩu.");
  assert.equal(formProblem({ pw: "abc", again: "abc", needCurrent: true, current: "" }), "Chưa gõ mật khẩu hiện tại.");
  assert.equal(formProblem({ pw: "abc", again: "abc", needCurrent: true, current: "x" }), null);
});

test("needsLogin: chỉ 401 của cổng đăng nhập ở /api", () => {
  assert.equal(needsLogin("/api/sessions/active", 401, "login required"), true);
  assert.equal(needsLogin("/api/auth/login", 401, "login required"), false);
  assert.equal(needsLogin("/api/sessions/active", 401, "wrong password"), false);
  assert.equal(needsLogin("/api/sessions/active", 403, "login required"), false);
});
