import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-chat-terminal-"));
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = "baton-chat-terminal-" + process.pid;
const bin = path.join(tmp, "bin");
mkdirSync(bin);
mkdirSync(path.join(tmp, "chat"));
process.env.PATH = bin + ":" + process.env.PATH;
const { chatRoute, closeAllChats } = await import("../src/chatRoutes.ts");
const { closeSession, readMeta } = await import("../src/sessions.ts");
const { writeReading } = await import("../src/quota.ts");
writeReading("codex", { fiveHour: { usedPercentage: 0, resetsAt_sec: null }, sevenDay: null });
const { capture } = await import("../src/tmux.ts");
for (const cli of ["claude", "codex", "copilot", "agy"]) {
  writeFileSync(path.join(bin, cli), '#!/bin/sh\nprintf "ARG=%s\\n" "$@"\nexec sleep 120\n', { mode: 0o755 });
}

const terminals = new Set<string>();
after(() => {
  for (const id of terminals) closeSession(id);
  closeAllChats();
  rmSync(tmp, { recursive: true, force: true });
});

function dialog(agent: string, nativeId?: string, mode = "auto") {
  const id = randomUUID();
  const dir = path.join(tmp, "chat");
  writeFileSync(path.join(dir, id + ".meta.json"), JSON.stringify({ id, agent, cwd: tmp, home: null, account: null, model: null, mode, createdAt: Date.now() }));
  if (nativeId !== undefined) writeFileSync(path.join(dir, id + ".jsonl"), JSON.stringify({ t: "init", sessionId: nativeId, seq: 1, at: Date.now() }) + "\n");
  return "/api/chat/sessions/" + id;
}

function open(url: string) {
  const result = chatRoute("POST", url + "/terminal", {}) as { sessionId: string };
  terminals.add(result.sessionId);
  return result.sessionId;
}

async function terminalOutput(id: string, expected: string) {
  for (let n = 0; n < 60; n++) {
    const screen = capture(id, { maxAgeMs: 0 }) ?? "";
    if (screen.includes(expected)) return screen;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail("Terminal never printed " + expected + ": " + capture(id, { maxAgeMs: 0 }));
}

for (const [agent, flag] of [["claude", "--resume"], ["codex", "resume"], ["copilot", "--resume"], ["antigravity", "--conversation"]]) {
  test(agent + " opens the recorded native conversation and reuses the running terminal", async () => {
    const nativeId = randomUUID();
    const url = dialog(agent, nativeId);
    const first = open(url);
    assert.equal(open(url), first);
    const screen = await terminalOutput(first, nativeId);
    assert.ok(screen.includes("ARG=" + flag + "\nARG=" + nativeId), screen);
    assert.ok(!screen.includes("ARG=--session-id"), screen);
    assert.throws(() => chatRoute("POST", url + "/messages", { text: "test" }), { status: 409 });
    closeSession(first);
    terminals.delete(first);
    const second = open(url);
    assert.notEqual(second, first);
    await terminalOutput(second, "ARG=" + nativeId);
  });
}

test("a Copilot dialog opened in plan mode resumes in plan mode", async () => {
  const nativeId = randomUUID();
  const screen = await terminalOutput(open(dialog("copilot", nativeId, "plan")), nativeId);
  assert.ok(screen.includes("ARG=--plan"), screen);
});

test("a dialog without a native conversation never opens a blank terminal", () => {
  const before = Object.keys(readMeta());
  assert.throws(() => open(dialog("codex")), { status: 409 });
  const malformed = dialog("claude");
  const id = malformed.slice(malformed.lastIndexOf("/") + 1);
  writeFileSync(path.join(tmp, "chat", id + ".jsonl"), JSON.stringify({ t: "init" }) + "\n");
  assert.throws(() => open(malformed), { status: 409 });
  assert.deepEqual(Object.keys(readMeta()), before);
});

test("options belong to the conversation's agent and unsupported selections fail before send", async () => {
  const url = dialog("claude");
  const { options } = await chatRoute("GET", url + "/options", {}) as { options: import("../src/dialogModels.ts").DialogOptions };
  assert.deepEqual(options.models.map(m => m.label), ["Opus 5.5", "Sonnet 5.5", "Fable 5.2", "Haiku 5.5"]);
  assert.ok(options.models.every(m => m.efforts.join("/") === "low/medium/high/xhigh/max"));
  assert.deepEqual(options.current, { model: "claude-opus-5-5", effort: "medium" });
  for (const settings of [{ model: "other" }, { model: options.current.model, effort: "ultra" }]) {
    await assert.rejects(async () => chatRoute("POST", url + "/messages", { text: "hello", settings }), { status: 400 });
  }
  const agy = dialog("antigravity");
  assert.deepEqual(await chatRoute("GET", agy + "/options", {}), { options: null });
  await assert.rejects(async () => chatRoute("POST", agy + "/messages", { text: "hello", settings: options.current }), { status: 400 });
});
