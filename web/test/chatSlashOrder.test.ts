import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseAnsi } from "../src/lib/ansi.ts";
import { detectApprovalMenu } from "../src/lib/approvalMenu.ts";
import { filterSlashCommands, isPickerSlashCommand, shouldOpenSlashPalette, slashCommandsFor } from "../src/lib/slashCommands.ts";
import { pinRankOf, reorderOnDrop, sortSessions, togglePin } from "../src/lib/sessionOrder.ts";
import { buildTerminalStreamUrl, parseTerminalStreamEvent } from "../src/lib/useTerminalStream.ts";
import type { Session } from "../src/fixtures/data.ts";

describe("slashCommands", () => {
  it("opens palette only for single-token leading slash input", () => {
    assert.equal(shouldOpenSlashPalette("/"), true);
    assert.equal(shouldOpenSlashPalette("/mod"), true);
    assert.equal(shouldOpenSlashPalette("/compact"), true);
    assert.equal(shouldOpenSlashPalette("/compact focus auth"), false);
    assert.equal(shouldOpenSlashPalette("hello /model"), false);
    assert.equal(shouldOpenSlashPalette("/model\nline2"), false);
  });

  it("filters and ranks prefix matches before substring matches", () => {
    const all = slashCommandsFor("claude");
    assert.ok(all.some((x) => x.cmd === "/model"));
    assert.ok(all.some((x) => x.cmd === "/compact"));
    const mod = filterSlashCommands("claude", "/mod");
    assert.equal(mod[0]?.cmd, "/model");
    const cmp = filterSlashCommands("antigravity", "/comp");
    assert.equal(cmp[0]?.cmd, "/compact");
    assert.equal(isPickerSlashCommand("claude", "/model"), true);
    assert.equal(isPickerSlashCommand("claude", "/compact"), false);
  });
});

describe("sessionOrder", () => {
  const mk = (uid: string, status: Session["status"], activityAt_ms: number, createdAt_ms = activityAt_ms): Session => ({
    uid,
    agent: "claude",
    dir: "baton_old",
    status,
    since: "",
    summary: uid,
    lines: [],
    activityAt_ms,
    createdAt_ms,
  });

  it("keeps pinned #1-#3 first and sorts remaining chronologically", () => {
    const list = [
      mk("old-rev", "review", 1000, 900),
      mk("mid-idle", "idle", 2000, 1500),
      mk("new-run", "running", 3000, 1000),
      mk("newest-created", "idle", 1500, 5000),
    ];
    const byActivity = sortSessions(list, { pinnedOrder: ["mid-idle"], sortMode: "activity" });
    assert.deepEqual(
      byActivity.map((s) => s.uid),
      ["mid-idle", "new-run", "newest-created", "old-rev"],
    );
    assert.equal(pinRankOf("mid-idle", ["mid-idle"]), 1);
    assert.equal(pinRankOf("new-run", ["mid-idle"]), null);

    const byCreated = sortSessions(list, { pinnedOrder: [], sortMode: "created" });
    assert.deepEqual(
      byCreated.map((s) => s.uid),
      ["newest-created", "mid-idle", "new-run", "old-rev"],
    );

    const byStatus = sortSessions(list, { pinnedOrder: ["mid-idle"], sortMode: "status" });
    assert.deepEqual(
      byStatus.map((s) => s.uid),
      ["mid-idle", "old-rev", "new-run", "newest-created"],
    );
  });

  it("pins dragged sessions into top #1-#3 slots and supports togglePin", () => {
    const visible = ["a", "b", "c", "d", "e"];
    const next1 = reorderOnDrop(visible, [], "d", "a", 3);
    assert.deepEqual(next1, ["d"]);

    const next2 = reorderOnDrop(["d", "a", "b", "c", "e"], next1, "e", "a", 3);
    assert.deepEqual(next2, ["d", "e"]);

    const next3 = reorderOnDrop(["d", "e", "a", "b", "c"], next2, "c", "a", 3);
    assert.deepEqual(next3, ["d", "e", "c"]);

    // Dragging a pinned item past slot 3 unpins it
    const unpinned = reorderOnDrop(["d", "e", "c", "a", "b"], next3, "e", "b", 3);
    assert.deepEqual(unpinned, ["d", "c"]);

    assert.deepEqual(togglePin("d", ["d", "c"]), ["c"]);
    assert.deepEqual(togglePin("x", ["a", "b", "c"], 3), ["x", "a", "b"]);
  });
});

describe("terminal stream & /model picker", () => {
  it("parses SSE payloads and builds stream URL safely", () => {
    assert.equal(
      buildTerminalStreamUrl("abc-123", { ansi: true, history: 600 }),
      "/api/terminal/abc-123/stream?ansi=1&history=600",
    );
    const parsed = parseTerminalStreamEvent(
      JSON.stringify({ screen: "Select model", state: "idle", attention: null, interactiveMenu: true }),
    );
    assert.deepEqual(parsed, { screen: "Select model", state: "idle", attention: null, interactiveMenu: true, prompt: null, activity: null });
    assert.equal(parseTerminalStreamEvent("{bad"), null);
  });

  it("detects unnumbered /model picker menu for mouse click", () => {
    const screen = [
      "Select a model",
      "❯ Claude Sonnet 5.5",
      "  Claude Opus 5.5",
      "  Claude Haiku 5.5",
      "↑/↓ to navigate · Enter to select · Esc to cancel",
    ].join("\n");
    const menu = detectApprovalMenu(parseAnsi(screen), true);
    assert.ok(menu);
    assert.equal(menu.selectedIndex, 0);
    assert.equal(menu.options.length, 3);
  });
});
