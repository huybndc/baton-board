import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { agyTranscriptPage, parseAgyTurns } from "../src/transcript.ts";

describe("Antigravity transcript cho tab Hội thoại", () => {
  it("parseAgyTurns đọc USER_INPUT (gỡ thẻ USER_REQUEST), tool_calls và PLANNER_RESPONSE", () => {
    const lines = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-09T13:10:00Z",
        content: "<USER_REQUEST>\nKiểm tra nút Mở phiên mới.\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-09T13:10:05Z",
        thinking: "Checking modal file",
        tool_calls: [
          { name: "read_file", arguments: { Path: "/home/dev/projects/baton_old/web/src/linear/NewSessionModal.tsx" } },
          { name: "run_command", arguments: { CommandLine: "npm test" } },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: "GENERIC",
        created_at: "2026-12-09T13:10:06Z",
        content: "raw tool output noise",
      }),
      JSON.stringify({
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-09T13:10:10Z",
        content: "Đã bỏ cụm chọn chế độ và giữ mọi phiên chạy trên **tmux**.",
      }),
    ];

    const turns = parseAgyTurns(lines);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].at, "2026-12-09T13:10:00Z");
    assert.equal(turns[0].rows[0].kind, "user");
    assert.equal(turns[0].rows[0].text, "Kiểm tra nút Mở phiên mới.");
    assert.equal(turns[0].rows[1].kind, "tool");
    assert.match(turns[0].rows[1].text, /read_file.*NewSessionModal\.tsx/);
    assert.equal(turns[0].rows[2].kind, "tool");
    assert.match(turns[0].rows[2].text, /run_command.*npm test/);
    assert.equal(turns[0].rows[3].kind, "assistant");
    assert.match(turns[0].rows[3].text, /\*\*tmux\*\*/);
  });

  it("agyTranscriptPage tìm đúng hội thoại theo thư mục và trả status ok", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-agy-tr-"));
    try {
      const home = path.join(tmp, ".gemini-acc2");
      const convId = "01ec141c-5223-49c4-9623-5093622d1d87";
      const cwd = "/home/dev/projects/baton_old.worktrees/mot-cach-chay-terminal";
      mkdirSync(path.join(home, "antigravity-cli", "cache"), { recursive: true });
      mkdirSync(path.join(home, "antigravity-cli", "conversations"), { recursive: true });
      mkdirSync(path.join(home, "antigravity-cli", "brain", convId, ".system_generated", "logs"), { recursive: true });

      writeFileSync(
        path.join(home, "antigravity-cli", "cache", "last_conversations.json"),
        JSON.stringify({ [cwd]: convId }),
      );
      writeFileSync(path.join(home, "antigravity-cli", "conversations", `${convId}.db`), "stub");
      writeFileSync(
        path.join(home, "antigravity-cli", "brain", convId, ".system_generated", "logs", "transcript.jsonl"),
        [
          JSON.stringify({ type: "USER_INPUT", created_at: "2026-12-09T13:10:00Z", content: "Xin chào" }),
          JSON.stringify({ type: "PLANNER_RESPONSE", created_at: "2026-12-09T13:10:02Z", content: "Chào bạn, đã sẵn sàng." }),
        ].join("\n") + "\n",
      );

      const page = agyTranscriptPage(cwd, Date.now() - 5000, null, home);
      assert.equal(page.view.status, "ok");
      if (page.view.status === "ok") {
        assert.equal(page.view.turns.length, 1);
        assert.equal(page.view.turns[0].rows[0].text, "Xin chào");
        assert.equal(page.view.turns[0].rows[1].text, "Chào bạn, đã sẵn sàng.");
      }
      assert.equal(page.older, null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
