import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { linesFromScreen, terminalOptions } from "../src/lib/screenLines.ts";

describe("linesFromScreen", () => {
  it("strips Antigravity CLI footer and rules so HeadMailbox shows the real reply", () => {
    const raw = [
      "Ghi nhận mức độ nghiêm trọng.",
      "Tôi vẫn đang chờ báo cáo từ phiên kiểm tra độc lập.",
      "",
      "────────────────────────────────────────────────────────────────────",
      ">",
      "────────────────────────────────────────────────────────────────────",
      "? for shortcuts",
      "auto · Gemini 4 Neon · medium",
      "",
    ].join("\n");

    const lines = linesFromScreen(raw);
    assert.equal(lines.at(-1), "Tôi vẫn đang chờ báo cáo từ phiên kiểm tra độc lập.");
    assert.equal(lines.some((l) => /\? for shortcuts|Gemini \d|^[─>]+$/.test(l.trim())), false);
  });

  it("strips Codex CLI prompt and status footer", () => {
    const raw = [
      "Đã kiểm tra xong, 11/11 test đạt.",
      "",
      "› Ask Codex to do anything",
      "  GPT-6.1-Sol default · ~/projects/baton_old · Sửa lỗi",
      "  ← for agents · ? for shortcuts",
    ].join("\n");

    const lines = linesFromScreen(raw);
    assert.equal(lines.at(-1), "Đã kiểm tra xong, 11/11 test đạt.");
  });

  it("strips Claude CLI prompt and shortcut footer", () => {
    const raw = [
      "Hoàn tất gộp nhánh main.",
      "────────────────────────",
      "❯ ",
      "────────────────────────",
      "  ⏵⏵ auto mode (shift+tab to cycle)",
    ].join("\n");

    const lines = linesFromScreen(raw);
    assert.equal(lines.at(-1), "Hoàn tất gộp nhánh main.");
  });
});


it("only reads the model and auto mode from CLI status lines", () => {
  assert.deepEqual(terminalOptions("Cân nhắc Opus 5.5 hoặc GPT-6.3-astra high"), {});
  assert.deepEqual(terminalOptions("›\nGPT-6.3-astra high \u00b7 ~/projects/Alpha"), { model: "GPT-6.3-astra" });
  assert.deepEqual(terminalOptions("auto \u00b7 Gemini 4 Neon \u00b7 medium"), { model: "Gemini 4 Neon" });
  assert.deepEqual(terminalOptions("Opus 5.5 \u00b7 Claude Max\n⏵⏵ auto mode on (shift+tab to cycle)"), { model: "Opus 5.5", mode: "auto" });
});
