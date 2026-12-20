import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPolicy } from "../src/policy.ts";

const file = (body: unknown) => {
  const f = path.join(mkdtempSync(path.join(os.tmpdir(), "baton-head-")), "policy.json");
  writeFileSync(f, JSON.stringify(body));
  return f;
};

describe("headOrder: thứ tự chọn agent làm đầu não, đọc từ cài đặt", () => {
  it("mặc định theo thứ tự chung khi file không ghi", () => {
    assert.deepEqual(loadPolicy(file({})).headOrder, ["claude", "antigravity", "codex", "copilot"]);
  });
  it("đọc thứ tự trong file, thiếu agent nào thì nối vào cuối", () => {
    assert.deepEqual(loadPolicy(file({ headOrder: ["copilot", "antigravity"] })).headOrder, ["copilot", "antigravity", "claude", "codex"]);
  });
  it("bỏ tên lạ và tên trùng", () => {
    assert.deepEqual(loadPolicy(file({ headOrder: ["gemini", "codex", "codex", 3] })).headOrder, ["codex", "claude", "antigravity", "copilot"]);
  });
});
