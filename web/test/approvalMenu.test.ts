import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseAnsi } from "../src/lib/ansi.ts";
import { detectApprovalMenu, keysForOptionClick } from "../src/lib/approvalMenu.ts";
import { CLAUDE_REVIEW_ANSI, SETTINGS_PREVIEW_ANSI } from "../src/fixtures/data.ts";

describe("detectApprovalMenu", () => {
  it("detects Claude numbered approval menu with cursor marker", () => {
    const screen = [
      "? Do you want to proceed?",
      "❯ 1. Yes, allow once",
      "  2. Allow for this session",
      "  3. No, cancel",
    ].join("\n");
    const menu = detectApprovalMenu(parseAnsi(screen), true);
    assert.ok(menu);
    assert.equal(menu.selectedIndex, 0);
    assert.equal(menu.options.length, 3);
    assert.equal(menu.options[0].lineIndex, 1);
    assert.equal(menu.options[1].lineIndex, 2);
    assert.equal(menu.options[2].lineIndex, 3);
    assert.equal(menu.options[0].selected, true);
    assert.equal(menu.options[2].selected, false);
  });

  it("detects menu inside box borders when option 2 is highlighted", () => {
    const screen = [
      "┌──────────────────────────────────────┐",
      "│ ? Trust the files in this folder?    │",
      "│   1. Yes, I trust this folder        │",
      "│ ❯ 2. No, exit                        │",
      "└──────────────────────────────────────┘",
    ].join("\n");
    const menu = detectApprovalMenu(parseAnsi(screen), false);
    assert.ok(menu);
    assert.equal(menu.selectedIndex, 1);
    assert.equal(menu.options.length, 2);
    assert.equal(menu.options[1].selected, true);
  });

  it("ignores normal numbered prose without approval context or cursor", () => {
    const screen = [
      "Summary of changes:",
      "1. Updated parser",
      "2. Added tests",
      "3. Built bundle",
    ].join("\n");
    const menu = detectApprovalMenu(parseAnsi(screen), false);
    assert.equal(menu, null);
  });

  const rule = "─".repeat(60);
  const inputPrompt = [rule, "❯ ", rule, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
  const detect = (lines: string[], hint = false) => detectApprovalMenu(parseAnsi(lines.join("\n")), hint);

  it("ignores a numbered list in the answer of a finished session", () => {
    const answer = [
      "  Chờ bạn",
      "",
      "  1. Quyết định mở tay khi quá ngưỡng.",
      "     - Tôi chọn giữ chặn, vì đó là Tài khoản hạn chế quota.",
      "  2. Đăng nhập tài khoản thứ hai.",
      "  3. Cho phép merge vào main và nạp lại server.",
      "  4. Duyệt mockup trước khi sửa web/.",
      "",
      "✻ Sautéed for 9m 28s · done 9:03 PM",
      "",
      ...inputPrompt,
    ];
    assert.equal(detect(answer), null);
    assert.equal(detect(answer, true), null);
  });

  it("ignores that list when a side panel paints a background on every row", () => {
    const panel = (text: string) => `${text.padEnd(50)}│\x1b[48;5;236m${" ".repeat(20)}\x1b[0m`;
    const screen = [panel("  1. Đăng nhập tài khoản."), panel("  2. Duyệt mockup.")];
    assert.equal(detect(screen), null);
    assert.equal(detect(screen, true), null);
  });

  it("ignores a list without a selected option even at the very bottom", () => {
    assert.equal(detect(["Do you want to proceed?", "1. Yes", "2. No"], true), null);
  });

  it("ignores a quoted dialog followed by more output", () => {
    const screen = ["Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "● Đó là hộp thoại cũ.", "", ...inputPrompt];
    assert.equal(detect(screen, true), null);
  });

  it("ignores a numbered draft typed into the input prompt", () => {
    const screen = [rule, "❯ 1. Sửa lỗi", "  2. Thêm test", rule, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
    assert.equal(detect(screen), null);
    assert.equal(detect(screen, true), null);
  });

  it("ignores bullet prose that mentions approval above the input prompt", () => {
    const screen = ["● Bạn duyệt giúp nhé.", "  Chưa merge gì.", "", ...inputPrompt];
    assert.equal(detect(screen, true), null);
  });

  it("detects a dialog with wrapped option text and a key-hint footer", () => {
    const menu = detect([
      "Would you like to proceed?",
      "  1. Yes, and auto-accept edits",
      "❯ 2. No, keep planning",
      "     and tell Claude what to change",
      "",
      " ctrl-g to edit in VS Code",
      " Esc to cancel · Tab to amend",
    ]);
    assert.equal(menu?.selectedIndex, 1);
  });

  it("detects a question box with a divider before its last option", () => {
    const menu = detect([
      "Chọn phương án?",
      "❯ 1. Phương án A",
      "     Gọn hơn",
      "  2. Phương án B",
      rule,
      "  3. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ]);
    assert.equal(menu?.options.length, 3);
  });

  it("detects a Codex approval box", () => {
    const menu = detect([
      "  Would you like to run the following command?",
      "› 1. Yes, proceed (y)",
      "  2. No, and tell Codex what to do differently (esc)",
      "",
      "  Press enter to confirm or esc to cancel",
    ]);
    assert.equal(menu?.options.length, 2);
  });

  it("detects an unnumbered cursor menu only while it is at the bottom", () => {
    const box = ["Allow once?", "", "❯ Yes", "  No"];
    assert.equal(detect(box, true)?.options.length, 2);
    assert.equal(detect([...box, "", "● Xong.", ...inputPrompt], true), null);
  });

  it("keeps the demo review screens clickable", () => {
    assert.ok(detectApprovalMenu(parseAnsi(CLAUDE_REVIEW_ANSI), true));
    assert.ok(detectApprovalMenu(parseAnsi(SETTINGS_PREVIEW_ANSI), true));
  });

  it("computes correct arrow + Enter key sequences", () => {
    assert.deepEqual(keysForOptionClick(0, 0), ["Enter"]);
    assert.deepEqual(keysForOptionClick(0, 2), ["Down", "Down", "Enter"]);
    assert.deepEqual(keysForOptionClick(2, 0), ["Up", "Up", "Enter"]);
    assert.deepEqual(keysForOptionClick(1, 0), ["Up", "Enter"]);
  });
});
