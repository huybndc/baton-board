import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Session, SessionStatus } from "../src/fixtures/data.ts";
import { mascotCell } from "../src/lib/mascot.ts";
import { orchestratorIds } from "../src/lib/sessionGroups.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("each agent has its own row", () => {
  const rows = (["claude", "antigravity", "codex", "copilot"] as const).map((a) => mascotCell(a, "running", false)?.row);
  assert.deepEqual(rows, [0, 1, 2, 3]);
  assert.equal(mascotCell("shell", "running", false), null);
});

test("each session state has its column", () => {
  const col = (s: SessionStatus) => mascotCell("claude", s, false)?.col;
  assert.deepEqual((["running", "review", "idle", "standby", "quota", "error"] as const).map(col), [0, 1, 2, 2, 3, 4]);
});

test("an orchestrator wears the crown unless it needs Huy", () => {
  const col = (s: SessionStatus) => mascotCell("claude", s, true)?.col;
  assert.deepEqual((["running", "idle", "standby"] as const).map(col), [5, 5, 5]);
  assert.deepEqual((["review", "quota", "error"] as const).map(col), [1, 3, 4]);
});

test("an orchestrator opened a session or has a plan", () => {
  const s = (uid: string, sessionId?: string) => ({ uid, openedBy: sessionId ? { agent: "Claude Code", sessionId } : { agent: "Huy" } }) as Session;
  const ids = orchestratorIds([s("a"), s("b", "a"), s("c")], [{ id: "p", error: "x" } as never]);
  assert.deepEqual([...ids].sort(), ["a", "p"]);
});

test("the sprite sheet is 6 states by 4 agents, with transparency", () => {
  const png = readFileSync(new URL("../public/mascots.png", import.meta.url));
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.equal(w / 6, h / 4, "square cells, 6 by 4");
  // Drawn at most 28 px: a cell must stay sharp on a 3x iPhone screen.
  assert.ok(w / 6 >= 84, `cell ${w / 6}px`);
  assert.ok(png[25] === 6 || (png[25] === 3 && png.includes(Buffer.from("tRNS"))), "RGBA, or palette with transparency");
  // Weak mobile network (19/12): the 1536x1024 RGBA sheet was 1.1 MB on every first board load.
  assert.ok(png.length <= 150 * 1024, `${Math.round(png.length / 1024)} KB`);
});

test("list and mailbox draw the mascot, crisp, and it is credited", () => {
  assert.match(read("src/linear/SessionList.tsx"), /<Mascot[^>]*size=\{28\}/);
  assert.match(read("src/linear/HeadMailbox.tsx"), /<Mascot[^>]*status=\{h.brain\?\.status \?\? "idle"\} lead size=\{28\}/);
  assert.match(read("src/linear/linear.css"), /\.ln-mascot \{[^}]*mascots\.png[^}]*image-rendering: pixelated/);
  assert.match(read("THIRD_PARTY_NOTICES.md"), /public\/mascots\.png.*OpenAI/);
});
