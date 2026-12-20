import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { agentFromMessage, cleanSubject, noticeOf, parseLog, type BuildInfo } from "../src/lib/buildInfo.ts";

describe("build info", () => {
  it("drops the conventional prefix and capitalises", () => {
    assert.equal(cleanSubject("fix(web): ô Nhập lại bắt buộc"), "Ô Nhập lại bắt buộc");
    assert.equal(cleanSubject("feat!: bỏ thanh độ mạnh"), "Bỏ thanh độ mạnh");
    assert.equal(cleanSubject("Sửa chữ nút"), "Sửa chữ nút");
  });

  it("names the agent from the Co-authored-by trailer", () => {
    assert.equal(agentFromMessage("x\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"), "copilot");
    assert.equal(agentFromMessage("x\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"), "claude");
    assert.equal(agentFromMessage("x\n\nCo-authored-by: Codex <codex@openai.com>"), "codex");
    assert.equal(agentFromMessage("x\n\nCo-authored-by: Antigravity <x@google.com>"), "antigravity");
    assert.equal(agentFromMessage("chỉ Huy sửa"), null);
  });

  it("parses git log records", () => {
    const log = "a1\x1ffeat(core): ghi nhớ thiết bị\x1f1796360000\x1fbody\n\nCo-authored-by: Copilot <c@x>\x1e\nb2\x1fdocs: ghi chú\x1f1796350000\x1f\x1e\n";
    assert.deepEqual(parseLog(log, "core"), [
      { repo: "core", sha: "a1", subject: "Ghi nhớ thiết bị", agent: "copilot", at: 1796360000 },
      { repo: "core", sha: "b2", subject: "Ghi chú", agent: null, at: 1796350000 },
    ]);
  });

  it("shows the newest three and marks commits by another agent", () => {
    const info: BuildInfo = {
      entry: "/assets/index-x.js",
      builtAt: "2026-12-04T06:02:00.000Z",
      sessionId: "s1",
      agent: "copilot",
      dirty: true,
      commits: [
        { repo: "web", sha: "1", subject: "Một", agent: "copilot", at: 4 },
        { repo: "core", sha: "2", subject: "Hai", agent: "claude", at: 5 },
        { repo: "web", sha: "3", subject: "Ba", agent: null, at: 3 },
        { repo: "web", sha: "4", subject: "Bốn", agent: "copilot", at: 1 },
        { repo: "core", sha: "5", subject: "Năm", agent: "copilot", at: 2 },
      ],
    };
    const n = noticeOf(info);
    assert.deepEqual(
      n.lines.map((l) => [l.subject, l.other]),
      [["Hai", "claude"], ["Một", null], ["Ba", null]],
    );
    assert.equal(n.more, 2);
    assert.equal(n.dirty, true);
    assert.equal(noticeOf({ ...info, sessionId: null, agent: null }).lines[0].other, "claude");
  });
});
