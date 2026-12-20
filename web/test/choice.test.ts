import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { activityView, canConfirm, permissionChoices, lastParagraphs, projectLabel, sameQuestion, sendChoice, sendableMenu, sendScreenChoice, shownOptions, type Activity, type ChoiceBox } from "../src/lib/choice.ts";
import { parseAnsi } from "../src/lib/ansi.ts";
import { detectApprovalMenu } from "../src/lib/approvalMenu.ts";
import { parseReplyChoice } from "../../core/src/prompt.ts";

const opt = (label: string, recommended = false) => ({ label, description: "", recommended });
const box = (over: Partial<ChoiceBox> = {}): ChoiceBox => ({
  header: "Duyệt",
  question: "Bạn duyệt chứ?",
  said: null,
  options: [opt("Duyệt", true), opt("Cần sửa"), opt("Type something."), opt("Chat about this")],
  selected: 0,
  otherIndex: 2,
  chatIndex: 3,
  ...over,
});

/** A fake session: `screens` are what successive reads see. */
function session(screens: (ChoiceBox | null)[]) {
  const sent: unknown[] = [];
  let read = 0;
  return {
    sent,
    deps: {
      readBox: async () => screens[Math.min(read++, screens.length - 1)],
      send: async (body: unknown) => void sent.push(body),
    },
  };
}

describe("choice box", () => {
  it("lists the choices in plain words and leaves out chatting", () => {
    assert.deepEqual(shownOptions(box()).map((o) => [o.index, o.label]), [[0, "Duyệt (agent đề xuất)"], [1, "Cần sửa"], [2, "Gõ câu trả lời khác"]]);
  });

  it("sends the position from a fresh read", async () => {
    const s = session([box({ selected: 2 })]);
    assert.equal(await sendChoice(s.deps, box(), 1), "sent");
    assert.deepEqual(s.sent, [{ expectedChoice: box({ selected: 2 }), optionIndex: 1 }]);
  });

  it("sends nothing when the question changed or is gone", async () => {
    for (const now of [box({ question: "Xoá nhánh chứ?" }), null]) {
      const s = session([now]);
      assert.equal(await sendChoice(s.deps, box(), 0), "changed");
      assert.deepEqual(s.sent, []);
    }
  });

  it("binds free text to the known option and rejects an unknown index", async () => {
    const s = session([box()]);
    assert.equal(await sendChoice(s.deps, box(), 2, "để mai"), "sent");
    assert.deepEqual(s.sent, [{ expectedChoice: box(), optionIndex: 2, text: "để mai" }]);
    assert.equal(await sendChoice(s.deps, box(), 99), "changed");
    assert.equal(s.sent.length, 1);
  });

  it("refuses the same labels for a different command or option description", async () => {
    for (const fresh of [box({said:"command B"}), box({options:box().options.map(o => ({...o, description:"new"}))})]) {
      const s = session([fresh]);
      assert.equal(await sendChoice(s.deps, box(), 0), "changed");
      assert.deepEqual(s.sent, []);
    }
  });

  it("ignores the cursor, not the choices, when comparing questions", () => {
    assert.ok(sameQuestion(box(), box({ selected: 1 })));
    assert.ok(!sameQuestion(box(), box({ options: [opt("Xoá"), opt("Cần sửa"), opt("Type something."), opt("Chat about this")] })));
  });
});

describe("buttons drawn from the terminal", () => {
  const menus: [string, string[], boolean][] = [
    ["numbered", ["? Do you want to proceed?", "❯ 1. Yes, allow once", "  2. No, cancel"], true],
    ["boxed", ["┌──────────────────────────────────────┐", "│ ? Trust the files in this folder?    │", "│   1. Yes, I trust this folder        │", "│ ❯ 2. No, exit                        │", "└──────────────────────────────────────┘"], false],
    ["codex", ["  Would you like to run the following command?", "› 1. Yes, proceed (y)", "  2. No, and tell Codex what to do differently (esc)", "", "  Press enter to confirm or esc to cancel"], false],
    ["unnumbered", ["Allow once?", "", "❯ Yes", "  No"], true],
  ];
  const fake = (raw: string) => {
    const sent: unknown[] = [];
    return { sent, deps: { readBox: async () => parseReplyChoice(raw), send: async (body: unknown) => void sent.push(body) } };
  };

  for (const [name, lines, hint] of menus) it(`every shown option of a ${name} menu is sent through the guarded path`, async () => {
    const raw = lines.join("\n");
    const menu = detectApprovalMenu(parseAnsi(raw), hint);
    assert.ok(menu);
    for (const o of menu.options) {
      const s = fake(raw);
      assert.equal(await sendScreenChoice(s.deps, raw, o.optionIndex, o.label), "sent", `${name} ${o.label}`);
      assert.deepEqual(s.sent, [{ expectedChoice: parseReplyChoice(raw), optionIndex: o.optionIndex }]);
    }
  });

  const stale: [string, (cmd: string) => string[]][] = [
    ["codex", c => ["  Would you like to run the following command?", "", `  $ ${c}`, "", "› 1. Yes, proceed (y)", "  2. No, and tell Codex what to do differently (esc)", "", "  Press enter to confirm or esc to cancel"]],
    ["unnumbered", c => [`$ ${c}`, "Allow once?", "", "❯ Yes", "  No"]],
    ["boxed", c => ["╭────────────────────────────╮", "│ Bash command               │", `│   ${c.padEnd(24)}│`, "│                            │", "│ Do you want to proceed?    │", "│ ❯ 1. Yes                   │", "│   2. No                    │", "╰────────────────────────────╯"]],
  ];
  for (const [name, screen] of stale) it(`a ${name} button drawn for one command sends nothing into another`, async () => {
    const shown = screen("ls docs").join("\n");
    const now = screen("rm -rf build").join("\n");
    const menu = detectApprovalMenu(parseAnsi(shown), true)!;
    for (const [index, label] of [[menu.options[0].optionIndex, menu.options[0].label], [undefined, undefined]] as const) {
      const sent: unknown[] = [];
      const deps = { readBox: async () => parseReplyChoice(now), send: async (b: unknown) => void sent.push(b) };
      assert.equal(await sendScreenChoice(deps, shown, index, label), "changed");
      assert.deepEqual(sent, []);
    }
  });

  it("answers, quotes, drafts, bullets and checkboxes are not choices the core accepts", () => {
    for (const lines of [
      ["● 1. Đã sửa parser", "  2. Đã thêm test"],
      ["Đã xong, chờ bạn duyệt.", "", "> 1. mở app", "  2. bấm nút"],
      ["╭──────────────────────╮", "│ > nhờ bạn duyệt giúp │", "│   file thứ hai       │", "╰──────────────────────╯"],
      ["Mình cho phép các mục sau", "", "* mục một", "* mục hai"],
      ["──────────────", "Chọn nhiều?", "❯ 1. [ ] a", "  2. [ ] b"],
    ]) assert.equal(parseReplyChoice(lines.join("\n")), null, lines.join(" / "));
  });

  it("only offers buttons the core will accept", () => {
    for (const raw of ["Do you want to proceed?\n\x1b[7m1. Yes\x1b[0m\n2. No", "Pick one\n\n❯ Alpha\n  Beta"]) {
      assert.ok(detectApprovalMenu(parseAnsi(raw), true));
      assert.equal(sendableMenu(raw, detectApprovalMenu(parseAnsi(raw), true)), null);
      assert.equal(canConfirm(raw), false);
    }
    const raw = menus[0][1].join("\n");
    assert.ok(sendableMenu(raw, detectApprovalMenu(parseAnsi(raw), true)));
    assert.ok(canConfirm("$ npm test\nWaiting for your approval. Enter to confirm."));
  });

  it("reject without a menu sends a guarded cancel, and nothing when the screen is unknown", async () => {
    const raw = "$ npm test\nWaiting for your approval. Enter to confirm.";
    const s = fake(raw);
    assert.equal(await sendScreenChoice(s.deps, raw, undefined, undefined, false), "sent");
    assert.deepEqual(s.sent, [{ expectedChoice: parseReplyChoice(raw), cancel: true }]);
    const unknown = fake("some prose");
    assert.equal(await sendScreenChoice(unknown.deps, "some prose", undefined, undefined, false), "changed");
    const moved = { sent: [] as unknown[], deps: { readBox: async () => null, send: async (b: unknown) => void moved.sent.push(b) } };
    assert.equal(await sendScreenChoice(moved.deps, raw, undefined, undefined, false), "changed");
    assert.deepEqual([unknown.sent, moved.sent], [[], []]);
  });
});

describe("turn status", () => {
  const activity = (over: Partial<Activity>): Activity => ({ kind: "done", detail: null, elapsedSec: null, tokens: null, doneAt: null, background: 0, ...over });

  it("says what is running and for how long", () => {
    const v = activityView(activity({ kind: "command", detail: "npm test", elapsedSec: 72, tokens: "2.1k" }));
    assert.deepEqual([v.tone, v.title, v.detail, v.right], ["run", "Đang chạy lệnh", "npm test", "1p 12s - ↓ 2.1k token - Esc để dừng"]);
  });

  it("separates finished, still running in the background, and waiting", () => {
    assert.equal(activityView(activity({ elapsedSec: 401, doneAt: "10:29 AM" })).right, "xong 10:29 AM - chạy 6p 41s");
    assert.equal(activityView(activity({ kind: "background", background: 1 })).title, "Xong lượt, còn 1 lệnh nền đang chạy");
    assert.equal(activityView(activity({ kind: "waiting" })).tone, "ask");
  });

  it("names the project of a worktree and keeps the end of a long message", () => {
    assert.equal(projectLabel("/home/dev/projects/Prompting.worktrees/ui-resources"), "Prompting - nhánh ui-resources");
    assert.equal(projectLabel("/home/dev/projects/baton_old"), "baton_old");
    assert.equal(lastParagraphs("một\n\nhai\n\nba"), "hai\n\nba");
  });
});

it("dialog decisions are bound to one pending request, never parsed from the command text",async()=>{
  const { dialogConfirmation, dialogDecision } = await import("../src/lib/choice.ts");
  const raw=dialogConfirmation({reqId:"rpc-2",seq:21,preview:"Bash\ngit status"});
  assert.equal(canConfirm(raw),true);
  assert.equal(canConfirm("dialog:broken"),false);
  for(const allow of [true,false]){
    assert.deepEqual(dialogDecision(raw,allow),{reqId:"rpc-2",seq:21,allow});
  }
  assert.equal(dialogDecision("git status",true),null);
});

it("maps permission menus to a session choice, never a persistent rule or an unrelated question", () => {
  const menu = (labels: string[]) => box({ question:"Do you want to proceed?", options:labels.map(l => opt(l)), otherIndex:null, chatIndex:null });
  assert.deepEqual(permissionChoices(menu(["Allow once", "Allow for this session", "Deny"])), {allow:1,deny:2});
  assert.deepEqual(permissionChoices(menu(["Yes", "Yes, and don’t ask again for this command", "No"])), {allow:1,deny:2});
  assert.deepEqual(permissionChoices(menu(["Yes, proceed (y)", "Yes, and don't ask again for commands that start with git (p)", "No, and tell Codex what to do differently (esc)"])), {allow:0,deny:2});
  assert.deepEqual(permissionChoices(menu(["Allow once", "Always allow", "Deny"])), {allow:0,deny:2});
  assert.equal(permissionChoices(menu(["Yes","No"])), null);
  assert.equal(permissionChoices(box()), null);
});
