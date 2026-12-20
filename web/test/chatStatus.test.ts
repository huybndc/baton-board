import assert from "node:assert/strict";
import { test } from "node:test";
import { chatStatus } from "../src/lib/chatModel.ts";

test("chatStatus: an interrupted chat is never shown as done", () => {
  assert.equal(chatStatus("interrupted"), "interrupted");
  assert.equal(chatStatus("working"), "running");
  assert.equal(chatStatus("waiting"), "review");
  assert.equal(chatStatus("idle"), "idle");
  assert.equal(chatStatus("closed"), "idle");
});
