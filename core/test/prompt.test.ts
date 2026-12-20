import assert from "node:assert/strict";
import { test } from "node:test";
import { parseActivity, parseChoiceBox } from "../src/prompt.ts";
import { classifyScreen } from "../src/screen.ts";

const RULE = "─".repeat(120);

// Claude's question box as seen on 28/11 (session e79a21d2).
const asking = [
  "● Ghi nhận: làm phương án A. Đây là thay đổi giao diện nên tôi dựng mockup trước.",
  "",
  "  Read 2 files, ran 4 shell commands",
  "",
  "● Mockup thông báo Có bản mới đã xong (góc dưới phải trên laptop). Tôi cần bạn",
  "  duyệt trước khi sửa code giao diện.",
  RULE,
  " ☐ Duyệt",
  "",
  '│ Mở UI Lab → "Báo có bản mới Baton (28-11)" → laptop-00-Duyệt mockup.html. Tải lại giữ chữ đang',
  "│ gõ trong ô nhập của phiên. Bạn duyệt để tôi code, gộp, reload Baton rồi đóng session này chứ?",
  "",
  "❯ 1. Duyệt, làm tới cuối (Recommended)",
  "     Code, test, gộp, reload Baton, kiểm phiên agent, ghi bàn giao rồi đóng session này. Không",
  "     push.",
  "  2. Cần sửa mockup",
  "     Ghi chỗ muốn sửa. Tôi sửa ảnh rồi hỏi lại, chưa đụng code.",
  "  3. Type something.",
  RULE,
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");

test("reads the question box word for word, with descriptions and what was said before it", () => {
  const box = parseChoiceBox(asking);
  assert.ok(box);
  assert.equal(box.header, "Duyệt");
  assert.match(box.question, /^Mở UI Lab → .*chữ đang gõ trong ô nhập của phiên\. Bạn duyệt .*chứ\?$/);
  assert.equal(box.said, "Mockup thông báo Có bản mới đã xong (góc dưới phải trên laptop). Tôi cần bạn duyệt trước khi sửa code giao diện.");
  assert.deepEqual(
    box.options.map((o) => [o.label, o.recommended]),
    [["Duyệt, làm tới cuối", true], ["Cần sửa mockup", false], ["Type something.", false], ["Chat about this", false]],
  );
  assert.match(box.options[0].description, /Không push\.$/);
  assert.deepEqual([box.selected, box.otherIndex, box.chatIndex], [0, 2, 3]);
});

test("a permission dialog keeps its command lines", () => {
  const box = parseChoiceBox([RULE, " Bash command", "", "   npm test", "   Run the tests", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No (esc)"].join("\n"));
  assert.ok(box);
  assert.match(box.question, /Bash command\n\n {2}npm test\n {2}Run the tests/);
  assert.equal(box.options.length, 2);
});

test("anything doubtful is null: no top rule, tabs, checkboxes, or text under the list", () => {
  assert.equal(parseChoiceBox(asking.split(RULE)[1]), null);
  assert.equal(parseChoiceBox(asking.replace(" ☐ Duyệt", "←  ☐ Phạm vi  ☐ Màu  ✔ Submit  →")), null);
  assert.equal(parseChoiceBox(asking.replace("2. Cần sửa mockup", "2. [ ] Cần sửa mockup")), null);
  assert.equal(parseChoiceBox(`${asking}\n● Đã nhận, tôi làm tiếp.`), null);
});

const activityOf = (lines: string[]) => {
  const raw = lines.join("\n");
  return parseActivity(raw, classifyScreen(raw));
};

test("a running command: its title, elapsed time and tokens", () => {
  const a = activityOf([
    "  Confirming the live page shows no false notice",
    "  ⎿  $ S=/tmp/x; cat > $S/live-version.mjs <<'EOF'",
    '     import { readdirSync } from "node:fs";',
    "",
    "✽ Topsy-turvying… (3m 48s · ↓ 21.8k tokens · thinking)",
    "  ⎿  Tip: Use /btw to ask a side question",
    RULE,
    "❯ ",
    RULE,
    "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
  ]);
  assert.deepEqual([a.kind, a.detail, a.elapsedSec, a.tokens], ["command", "Confirming the live page shows no false notice", 228, "21.8k"]);
});

test("thinking without a tool block", () => {
  const a = activityOf(["● Tôi xem lại.", "", "✻ Pondering… (35s · ↓ 3.4k tokens · thinking)", "  esc to interrupt"]);
  assert.deepEqual([a.kind, a.elapsedSec], ["thinking", 35]);
});

test("a finished turn, also next to a side pane and with a shell left running", () => {
  const done = activityOf(["● Xong.", "✻ Cooked for 6m 41s · done 10:29 AM", RULE, "❯ "]);
  assert.deepEqual([done.kind, done.elapsedSec, done.doneAt], ["done", 401, "10:29 AM"]);
  const bg = activityOf(["● Đang đo.                 │ 128  code", "✻ Sautéed for 16s · done 10:36 AM · 1 shell still running          │────", "❯ "]);
  assert.deepEqual([bg.kind, bg.background], ["background", 1]);
  const two = activityOf(["✻ Brewed for 3s · 1 shell, 1 monitor still running", RULE, "❯ "]);
  assert.deepEqual([two.kind, two.background], ["background", 2]);
  const agents = activityOf(["✻ Brewed for 3s · done 1:05 AM · 3 local agents still running", RULE, "❯ "]);
  assert.deepEqual([agents.kind, agents.background, agents.doneAt], ["background", 3, "1:05 AM"]);
});

test("a question box is waiting for Huy", () => {
  assert.equal(activityOf(asking.split("\n")).kind, "waiting");
});

test("text touching a side pane is cut at its border, and a step timer leaves the title", () => {
  const pane = (left: string) => `${left.padEnd(100)}│  8 + diff`;
  const lines = [
    ...Array.from({ length: 8 }, (_, i) => pane(`  line ${i}`)),
    pane("  Removing old screenshots · 49s"),
    pane(`  ⎿  $ rm -- ${"x".repeat(86)}`),
    pane(""),
    pane("· Ebbing… (1m 59s · ↓ 6.3k tokens)"),
    "  ⏵⏵ auto mode on · esc to interrupt",
  ];
  const a = activityOf(lines);
  assert.deepEqual([a.kind, a.detail, a.elapsedSec], ["command", "Removing old screenshots", 119]);
});

test("guarded reply checks question and cursor before moving and before Enter", async () => {
  const { replyToChoice } = await import("../src/choiceReply.ts");
  const box = parseChoiceBox(asking)!;
  const moved = asking.replace("❯ 1.", "  1.").replace("  2.", "❯ 2.");
  for (const [screens, accepted, keys] of [
    [[moved], false, []],
    [[asking, moved.replace("Cần sửa mockup", "Another option")], false, ["\x1b[B"]],
    [[asking, moved], true, ["\x1b[B", "\r"]],
  ] as const) {
    let pos = 0;
    const sent: string[] = [];
    const result = await replyToChoice({expectedChoice:box, optionIndex:1}, {
      screen: () => screens[Math.min(pos++, screens.length - 1)],
      send: bytes => { sent.push(bytes); return true; },
      wait: async () => {},
    });
    assert.equal(result, accepted);
    assert.deepEqual(sent, keys);
  }
});

test("a command with an explicit Enter instruction can be confirmed, unrelated approval prose cannot", async () => {
  const { parseTerminalChoice } = await import("../src/prompt.ts");
  const raw = "$ npm test\nWaiting for your approval. Enter to confirm.";
  const box = parseTerminalChoice(raw);
  assert.equal(box?.question, raw);
  assert.deepEqual(box?.options.map(o => o.label), ["Enter to confirm"]);
  assert.equal(parseTerminalChoice(raw + "\n❯ "), null);
  assert.equal(parseTerminalChoice("Waiting for your approval."), null);
});

test("the unframed tmux fixture with a question and navigation footer is also a guarded choice", async () => {
  const { parseTerminalChoice } = await import("../src/prompt.ts");
  const raw = "? Do you want to proceed?\n❯ 1. Yes, allow once\n  2. No\nUse ↑/↓ and Enter to confirm";
  assert.equal(parseTerminalChoice(raw)?.options[0].label, "Yes, allow once");
  assert.equal(parseTerminalChoice("unrelated transcript\n" + raw), null);
});

test("free text is submitted only after seeing its option selected", async () => {
  const { replyToChoice } = await import("../src/choiceReply.ts");
  const expectedChoice = parseChoiceBox(asking)!;
  const moved = asking.replace("❯ 1.", "  1.").replace("  3.", "❯ 3.");
  for (const reach of [true, false]) {
    const sent: string[] = [];
    const ok = await replyToChoice({ expectedChoice, optionIndex: 2, text: "để mai" }, {
      screen: () => reach && sent.length ? moved : asking,
      send: bytes => { sent.push(bytes); return true; },
      wait: async () => {},
    });
    assert.equal(ok, reach);
    assert.deepEqual(sent, reach ? ["\x1b[B\x1b[B", "\x1b[200~để mai\x1b[201~\r"] : ["\x1b[B\x1b[B"]);
  }
});

test("a guarded cancel sends Esc only into the question that was shown", async () => {
  const { replyToChoice } = await import("../src/choiceReply.ts");
  const expectedChoice = parseChoiceBox(asking)!;
  for (const [screen, ok] of [[asking, true], [asking.replace("Cần sửa mockup", "Another option"), false]] as const) {
    const sent: string[] = [];
    const result = await replyToChoice({ expectedChoice, cancel: true }, {
      screen: () => screen, send: bytes => { sent.push(bytes); return true; }, wait: async () => {},
    });
    assert.equal(result, ok);
    assert.deepEqual(sent, ok ? ["\x1b"] : []);
  }
  const sent: string[] = [];
  assert.equal(await replyToChoice({ expectedChoice, cancel: true, optionIndex: 0 }, {
    screen: () => asking, send: bytes => { sent.push(bytes); return true; }, wait: async () => {},
  }), false);
  assert.deepEqual(sent, []);
});

test("a fallback menu question keeps its command, so the server refuses a box for another command", async () => {
  const { replyToChoice } = await import("../src/choiceReply.ts");
  const { parseReplyChoice } = await import("../src/prompt.ts");
  const codex = (c: string) => ["  Would you like to run the following command?", "", `  $ ${c}`, "", "› 1. Yes, proceed (y)", "  2. No (esc)", "", "  Press enter to confirm or esc to cancel"].join("\n");
  const expectedChoice = parseReplyChoice(codex("ls docs"))!;
  assert.match(expectedChoice.question, /\$ ls docs/);
  for (const body of [{ expectedChoice, optionIndex: 0 }, { expectedChoice, cancel: true }]) {
    const sent: string[] = [];
    assert.equal(await replyToChoice(body, { screen: () => codex("rm -rf build"), send: b => { sent.push(b); return true; }, wait: async () => {} }), false);
    assert.deepEqual(sent, []);
  }
});

test("a long command or one with --- lines stays whole in the fallback question", async () => {
  const { replyToChoice } = await import("../src/choiceReply.ts");
  const { parseReplyChoice } = await import("../src/prompt.ts");
  const tail = ["", "› 1. Yes, proceed (y)", "  2. No (esc)", "", "  Press enter to confirm or esc to cancel"];
  const screens = [
    (c: string) => ["  Would you like to run the following command?", "", `  $ ${c} <<'EOF'`, ...Array.from({ length: 30 }, (_, i) => `  line ${i}`), "  EOF", ...tail],
    (c: string) => ["  Would you like to run the following command?", "", `  $ ${c} <<'EOF'`, "  ---", "  ====", "  title: x", "  EOF", ...tail],
    (c: string) => ["  Would you like to run the following command?", "", `  $ ${c} <<'EOF'`, "  └── src", "  ┌──────┐", "  EOF", ...tail],
  ];
  for (const screen of screens) {
    const expectedChoice = parseReplyChoice(screen("cat > notes.md").join("\n"))!;
    assert.match(expectedChoice.question, /cat > notes\.md/);
    const sent: string[] = [];
    assert.equal(await replyToChoice({ expectedChoice, optionIndex: 0 }, {
      screen: () => screen("ssh prod sh").join("\n"), send: b => { sent.push(b); return true; }, wait: async () => {},
    }), false);
    assert.deepEqual(sent, []);
  }
});
