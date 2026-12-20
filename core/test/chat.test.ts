import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-chat-"));
process.env.BATON_HOME = tmp;
const { translateClaude, claudeChatArgv, ChatSession, readChatLog } = await import("../src/chat.ts");
after(() => rmSync(tmp, { recursive: true, force: true }));

test("translateClaude: real stream gives init, deltas, tool, permission, result", () => {
  const lines = readFileSync(new URL("./fixtures/claude-stream.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean);
  const ev = lines.flatMap((l) => translateClaude(JSON.parse(l)));
  const kinds = ev.map((e) => e.t);
  assert.equal(kinds[0], "init");
  for (const k of ["text_delta", "thinking_delta", "tool_use", "permission", "tool_result", "text", "turn_end"]) assert.ok(kinds.includes(k as never), k);
  const perm = ev.find((e) => e.t === "permission");
  assert.equal(perm?.t === "permission" && perm.tool, "Bash");
  const end = ev.at(-1);
  assert.deepEqual([end?.t, end?.t === "turn_end" && end.ok], ["turn_end", true]);
  assert.deepEqual(translateClaude({ type: "rate_limit_event" }), []);
  assert.deepEqual(translateClaude(null), []);
});

test("claudeChatArgv: permission prompts go to the host; resume beats session-id", () => {
  const a = claudeChatArgv({ model: "haiku", sessionId: "s1" });
  assert.ok(a.join(" ").includes("--permission-prompt-tool stdio"));
  assert.ok(a.join(" ").includes("--session-id s1"));
  assert.ok(!claudeChatArgv({ resume: "s1", sessionId: "s2" }).includes("--session-id"));
});

test("ChatSession: send, permission allow, result, log survives reload", async () => {
  const bin = path.join(tmp, "fake-claude.cjs");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const out = (o) => console.log(JSON.stringify(o));
out({ type: "system", subtype: "init", session_id: "S", model: "fake", permissionMode: "default" });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.type === "user") out({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" },
    permission_suggestions: [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls" }], behavior: "allow", destination: "localSettings" },
      { type: "addDirectories", directories: ["/tmp/sample"], destination: "session" }
    ] } });
  if (m.type === "control_response") {
    out({ type: "assistant", message: { content: [{ type: "text", text: JSON.stringify(m.response.response) }] } });
    out({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.01 });
  }
});
`,
  );
  chmodSync(bin, 0o755);
  const s = new ChatSession({ id: "t1", cwd: tmp, bin });
  s.send("hi");
  await waitFor(() => s.state === "waiting");
  assert.equal(s.answer("nope", true), false);
  assert.equal(s.answer("r1", true), true);
  await waitFor(() => s.state === "idle");
  const texts = s.events.filter((e) => e.t === "text").map((e) => (e.t === "text" ? e.text : ""));
  s.close();
  assert.deepEqual(texts.map(t => JSON.parse(t)), [{
    behavior: "allow", updatedInput: { command: "ls" },
    updatedPermissions: [
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls" }], behavior: "allow", destination: "session" },
      { type: "addDirectories", directories: ["/tmp/sample"], destination: "session" },
    ],
  }]);
  const saved = readChatLog("t1");
  assert.ok(saved.some((e) => e.t === "permission_done"));
  assert.deepEqual(saved.map((e) => e.seq), saved.map((_, i) => i + 1));
});

async function waitFor(f: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("Claude applies both flags before writing the next message and never sends under a rejected configuration", async () => {
  const bin = path.join(tmp, "turn-flags.cjs");
  writeFileSync(bin, `#!/usr/bin/env node
const rl = require("node:readline").createInterface({input:process.stdin});
const log = (value) => console.log(JSON.stringify(value));
let applied = "original";
rl.on("line", line => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const {model,effortLevel} = msg.request.settings;
    const ok = msg.request.subtype === "apply_flag_settings" && effortLevel !== "max";
    setTimeout(() => {
      if (ok) applied = model + "/" + effortLevel;
      log({type:"control_response",response:{request_id:msg.request_id,subtype:ok?"success":"error",error:"effort refused"}});
    }, 30);
  } else if (msg.type === "user") log({type:"result",subtype:"success",result:msg.message.content + "/" + applied});
});`, { mode: 0o755 });
  const s = new ChatSession({ id: "flags", cwd: tmp, bin });
  try {
    s.send("first");
    await waitFor(() => s.state === "idle");
    s.send("second", [], { model: "claude-fable-5-2", effort: "xhigh" });
    await waitFor(() => s.state === "idle");
    s.send("rejected", [], { model: "claude-haiku-5-5", effort: "max" });
    await waitFor(() => s.state === "idle");
    s.send("after");
    await waitFor(() => s.state === "idle");
    assert.deepEqual(s.events.filter(e => e.t === "turn_end").map(e => [e.ok, e.result]), [
      [true, "first/original"], [true, "second/claude-fable-5-2/xhigh"], [false, ""], [true, "after/claude-fable-5-2/xhigh"],
    ]);
    assert.equal(s.events.filter(e => e.t === "turn_settings").length, 1);
  } finally { s.close(); }
});
