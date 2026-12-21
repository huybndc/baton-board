import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyDesktopProcess,
  focusExternalHead,
  inspectExternalHeads,
  parseAgyTranscript,
  parseClaudeTranscript,
  type DesktopWindow,
} from "../src/externalHeads.ts";

test("classifyDesktopProcess extracts generic profile names from --user-data-dir", () => {
  assert.deepEqual(
    classifyDesktopProcess("/usr/lib/claude-desktop/claude-desktop --ozone-platform=x11"),
    { appFamily: "claude", profileName: null },
  );
  assert.deepEqual(
    classifyDesktopProcess("/usr/lib/claude-desktop/claude-desktop --user-data-dir=/home/demo/.config/Claude-Work"),
    { appFamily: "claude", profileName: "Work" },
  );
  assert.deepEqual(
    classifyDesktopProcess("/usr/share/antigravity/antigravity --user-data-dir=/home/demo/.config/Antigravity-2"),
    { appFamily: "antigravity", profileName: "2" },
  );
});

test("parseAgyTranscript and parseClaudeTranscript detect states and clean lastLine", () => {
  const now = Date.parse("2026-12-21T05:35:00Z");
  const agyLog = JSON.stringify({
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: "2026-12-21T05:34:45Z",
    content: "Running **checks** · step 1.",
    tool_calls: [{ name: "run_command" }],
  });
  const r1 = parseAgyTranscript(agyLog, now - 10_000, now);
  assert.equal(r1.state, "working");
  assert.equal(r1.lastLine, "Running checks - step 1.");

  const claudeLog = [
    JSON.stringify({ message: { role: "assistant", content: [{ type: "text", text: "Finished updating tests." }] } }),
    JSON.stringify({ type: "system", subtype: "stop_hook_summary" }),
  ].join("\n");
  const r2 = parseClaudeTranscript(claudeLog, now - 90_000, now);
  assert.equal(r2.state, "waiting");
  assert.equal(r2.lastLine, "Finished updating tests.");
});

test("inspectExternalHeads adapts labels for single vs multi-profile and respects platform", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "baton-pub-ext-"));
  const agyDir = path.join(tmp, ".gemini", "antigravity", "brain", "sess-1", ".system_generated", "logs");
  fs.mkdirSync(agyDir, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(
    path.join(agyDir, "transcript.jsonl"),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: new Date(now - 60_000).toISOString(),
      content: "Ready for review.",
    }) + "\n",
  );

  const singleWin: DesktopWindow[] = [
    { id: "0x1", pid: 10, wmClass: "antigravity.antigravity", title: "demo-app", appFamily: "antigravity", profileName: "2" },
  ];
  const infoSingle = inspectExternalHeads(
    [{ sessionId: "sess-1", agent: "antigravity", name: "demo-app" }],
    { homeDir: tmp, platform: "linux", now: () => now, listWindows: () => singleWin },
  );
  assert.equal(infoSingle["sess-1"].accountLabel, "Antigravity");
  assert.equal(infoSingle["sess-1"].canFocus, true);

  const multiWins: DesktopWindow[] = [
    { id: "0x1", pid: 10, wmClass: "antigravity.antigravity", title: "other", appFamily: "antigravity", profileName: null },
    { id: "0x2", pid: 11, wmClass: "antigravity.antigravity", title: "demo-app", appFamily: "antigravity", profileName: "Work" },
  ];
  const infoMulti = inspectExternalHeads(
    [{ sessionId: "sess-1", agent: "antigravity", name: "demo-app" }],
    { homeDir: tmp, platform: "linux", now: () => now, listWindows: () => multiWins },
  );
  assert.equal(infoMulti["sess-1"].accountLabel, "Antigravity - Work");

  let focused = "";
  const focusRes = focusExternalHead(
    { agent: "antigravity", profileName: "Work", title: "demo-app" },
    { platform: "linux", listWindows: () => multiWins, activateWindow: (id) => { focused = id; } },
  );
  assert.equal(focusRes.ok, true);
  assert.equal(focused, "0x2");

  const winOs = inspectExternalHeads(
    [{ sessionId: "sess-1", agent: "antigravity", name: "demo-app" }],
    { homeDir: tmp, platform: "win32", now: () => now, listWindows: () => [] },
  );
  assert.equal(winOs["sess-1"].canFocus, false);

  fs.rmSync(tmp, { recursive: true, force: true });
});
