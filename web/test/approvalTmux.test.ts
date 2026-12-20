import { permissionChoices } from "../src/lib/choice.ts";
import { parseReplyChoice } from "../../core/src/prompt.ts";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAnsi, trimTrailingEmptyAnsiLines } from "../src/lib/ansi.ts";
import { detectApprovalMenu, keysForOptionClick } from "../src/lib/approvalMenu.ts";

// Dedicated isolated socket so this test NEVER touches tmux -L mulmoterminal or parent $TMUX.
const SOCKET = "baton-test";

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return env;
}

function tmux(args: string[]): string {
  return execFileSync("tmux", ["-L", SOCKET, ...args], {
    env: cleanEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryKillTestServer(): void {
  try {
    tmux(["kill-server"]);
  } catch {
    // Server already stopped
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MENU_SCRIPT = `
import os, sys, tty, termios

out_path = sys.argv[1]
start_idx = int(sys.argv[2]) if len(sys.argv) > 2 else 0

options = [
    (1, "Yes, allow once"),
    (2, "Yes, allow for this session"),
    (3, "No, tell Claude what to do differently"),
]
idx = max(0, min(len(options) - 1, start_idx))

def render():
    sys.stdout.write("\\x1b[2J\\x1b[H")
    sys.stdout.write("\\x1b[33m?\\x1b[0m \\x1b[1mDo you want to proceed?\\x1b[0m\\r\\n")
    for i, (num, label) in enumerate(options):
        if i == idx:
            sys.stdout.write(f"\\x1b[36;1m❯ {num}. {label}\\x1b[0m\\r\\n")
        else:
            sys.stdout.write(f"  {num}. {label}\\r\\n")
    sys.stdout.write("\\r\\n\\x1b[90mUse ↑/↓ and Enter to confirm\\x1b[0m\\r\\n")
    sys.stdout.flush()

fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
try:
    tty.setraw(fd)
    render()
    while True:
        ch = os.read(fd, 1)
        if not ch:
            break
        if ch in (b"\\r", b"\\n"):
            num, label = options[idx]
            with open(out_path, "w", encoding="utf-8") as fp:
                fp.write(f"{num}|{label}")
            sys.stdout.write(f"\\r\\nSELECTED:{num}:{label}\\r\\n")
            sys.stdout.flush()
            break
        if ch == b"\\x1b":
            seq = os.read(fd, 2)
            if seq in (b"[A", b"OA"):
                idx = max(0, idx - 1)
                render()
            elif seq in (b"[B", b"OB"):
                idx = min(len(options) - 1, idx + 1)
                render()
        elif ch == b"\\x03":
            break
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
`;

async function waitForScreen(sessionName: string, pattern: RegExp, timeoutMs = 4000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const captured = tmux(["capture-pane", "-t", sessionName, "-e", "-p"]);
      if (pattern.test(captured)) return captured;
    } catch {
      // Pane still starting
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for menu in tmux -L ${SOCKET} session ${sessionName}`);
}

async function waitForFile(filePath: string, timeoutMs = 4000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const content = readFileSync(filePath, "utf8").trim();
      if (content) return content;
    } catch {
      // Not written yet
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for selection output at ${filePath}`);
}

async function runTmuxApprovalCase(opts: {
  caseName: string;
  initialIndex: number;
  clickTargetIndex: number;
  expectedKeys: string[];
  expectedChoice: string;
}): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "baton-approval-test-"));
  const scriptPath = join(dir, "menu.py");
  const outPath = join(dir, "result.txt");
  const sessionName = `approve-${opts.caseName}`;
  writeFileSync(scriptPath, MENU_SCRIPT, "utf8");

  try {
    tryKillTestServer();
    tmux([
      "new-session",
      "-d",
      "-s",
      sessionName,
      "-x",
      "120",
      "-y",
      "24",
      "python3",
      scriptPath,
      outPath,
      String(opts.initialIndex),
    ]);

    const rawAnsiScreen = await waitForScreen(sessionName, /Do you want to proceed/);
    const lines = trimTrailingEmptyAnsiLines(parseAnsi(rawAnsiScreen));
    const menu = detectApprovalMenu(lines, true);

    assert.ok(menu, "detectApprovalMenu should detect the live tmux ANSI approval dialog");
    assert.equal(menu.options.length, 3);
    assert.equal(menu.selectedIndex, opts.initialIndex);

    const box = parseReplyChoice(rawAnsiScreen);
    assert.ok(box);
    const actions = permissionChoices(box);
    assert.deepEqual(actions, { allow: 1, deny: 2 });
    const target = opts.clickTargetIndex === 0 ? 0 : opts.clickTargetIndex === 1 ? actions.allow : actions.deny;
    const keys = keysForOptionClick(menu.selectedIndex, target);
    assert.deepEqual(keys, opts.expectedKeys);

    for (const key of keys) {
      tmux(["send-keys", "-t", sessionName, key]);
      await sleep(50);
    }

    const result = await waitForFile(outPath);
    assert.equal(result, opts.expectedChoice);
  } finally {
    tryKillTestServer();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("approvalMenu live tmux verification (tmux -L baton-test)", () => {
  after(() => {
    tryKillTestServer();
  });

  it("clicks option 3 (No) from cursor on option 1 via Down, Down, Enter", async () => {
    await runTmuxApprovalCase({
      caseName: "down-to-3",
      initialIndex: 0,
      clickTargetIndex: 2,
      expectedKeys: ["Down", "Down", "Enter"],
      expectedChoice: "3|No, tell Claude what to do differently",
    });
  });

  it("clicks option 1 (Yes) when already selected via Enter", async () => {
    await runTmuxApprovalCase({
      caseName: "stay-1",
      initialIndex: 0,
      clickTargetIndex: 0,
      expectedKeys: ["Enter"],
      expectedChoice: "1|Yes, allow once",
    });
  });

  it("clicks option 2 from cursor on option 3 via Up, Enter", async () => {
    await runTmuxApprovalCase({
      caseName: "up-to-2",
      initialIndex: 2,
      clickTargetIndex: 1,
      expectedKeys: ["Up", "Enter"],
      expectedChoice: "2|Yes, allow for this session",
    });
  });
});
