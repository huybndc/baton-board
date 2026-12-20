import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openerLabel, openerTitle, formatHeadLine } from "../src/lib/opener.ts";

describe("openerLabel", () => {
  it("names the agent and its short session id", () => {
    assert.equal(openerLabel({ agent: "Claude Code", sessionId: "f4dae703-5490-4b7f" }), "Claude Code mở (f4dae703)");
    assert.equal(openerLabel({ agent: "agy" }), "agy mở");
    assert.equal(openerLabel({ agent: "Huy" }), "Huy mở");
  });

  it("says so when nobody signed, and stays silent for an older core", () => {
    assert.equal(openerLabel(null), "không rõ ai mở");
    assert.equal(openerLabel(undefined), null);
  });

  it("keeps the full id and the note for hovering", () => {
    assert.equal(openerTitle({ agent: "Claude Code", sessionId: "f4dae703-5490", note: "gộp nền" }), "Claude Code - f4dae703-5490 - gộp nền");
    assert.equal(openerTitle(null), undefined);
  });
});

describe("formatHeadLine", () => {
  it("puts opener last and counts children without the conductor", () => {
    assert.equal(formatHeadLine("Antigravity", 3, 0, { role: "head", status: "idle", openedBy: { agent: "Claude" } }), "Antigravity - 2 phiên con - 0 đang chạy (do Claude mở)");
    assert.equal(formatHeadLine("Antigravity", 3, 2, { role: "head", status: "running", openedBy: { agent: "Claude" } }), "Antigravity - 2 phiên con - 1 đang chạy (do Claude mở)");
  });
  it("handles external conductors and no children", () => {
    assert.equal(formatHeadLine("Chạy ngoài Baton", 2, 1, null), "Chạy ngoài Baton - 2 phiên con - 1 đang chạy");
    assert.equal(formatHeadLine("Claude", 1, 0, { role: "head", status: "idle", openedBy: { agent: "Huy" } }), "Claude - 0 phiên con - 0 đang chạy (do Huy mở)");
  });
});
