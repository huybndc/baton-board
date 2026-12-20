import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clampMenuPosition, sessionActionForKey, sessionMenuItems } from "../src/lib/sessionMenu.ts";

describe("sessionMenuItems", () => {
  it("offers open, pin, archive and close in that order", () => {
    const items = sessionMenuItems({ pinRank: null, closeArmed: false });
    assert.deepEqual(items.map((i) => i.action), ["open", "pin", "archive", "close"]);
    assert.equal(items[1].label, "Ghim lên đầu");
    assert.equal(items[3].label, "Đóng phiên…");
  });

  it("shows the pin rank and the close confirm step", () => {
    const items = sessionMenuItems({ pinRank: 2, closeArmed: true });
    assert.equal(items[1].label, "Bỏ ghim #2");
    assert.equal(items[3].label, "Bấm D lần nữa để đóng");
    assert.equal(items[3].danger, true);
  });
});

describe("clampMenuPosition", () => {
  const menu = { width: 200, height: 160 };
  const vp = { width: 1280, height: 720 };
  it("keeps the click point when there is room", () => {
    assert.deepEqual(clampMenuPosition(100, 100, menu, vp), { left: 100, top: 100 });
  });
  it("pulls the menu back inside near the right and bottom edges", () => {
    assert.deepEqual(clampMenuPosition(1270, 710, menu, vp), { left: 1072, top: 552 });
  });
  it("never goes past the top-left margin", () => {
    assert.deepEqual(clampMenuPosition(-20, -5, menu, vp), { left: 8, top: 8 });
  });
});

describe("sessionActionForKey", () => {
  it("maps A to archive and D to close, either case", () => {
    assert.equal(sessionActionForKey({ key: "a" }), "archive");
    assert.equal(sessionActionForKey({ key: "A" }), "archive");
    assert.equal(sessionActionForKey({ key: "d" }), "close");
  });
  it("ignores other keys and modifier combos", () => {
    assert.equal(sessionActionForKey({ key: "x" }), null);
    assert.equal(sessionActionForKey({ key: "a", ctrlKey: true }), null);
    assert.equal(sessionActionForKey({ key: "d", metaKey: true }), null);
  });
  it("shows the letters next to the menu items", () => {
    const items = sessionMenuItems({ pinRank: null, closeArmed: false });
    assert.equal(items.find((i) => i.action === "archive")?.hint, "A");
    assert.equal(items.find((i) => i.action === "close")?.hint, "D");
  });
});
