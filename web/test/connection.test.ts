import assert from "node:assert/strict";
import test from "node:test";
import { demoBannerText, isConnecting } from "../src/lib/connection.ts";

test("đang nối: không hiện chữ dữ liệu mẫu", () => {
  const c = { kind: "demo", reason: "connecting" } as const;
  assert.equal(isConnecting(c), true);
  assert.equal(demoBannerText(c, "x"), null);
});

test("offline và live không phải đang nối", () => {
  assert.equal(isConnecting({ kind: "demo", reason: "offline" }), false);
  assert.equal(isConnecting({ kind: "live" }), false);
});
