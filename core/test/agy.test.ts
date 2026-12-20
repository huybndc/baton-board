import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-agy-"));
process.env.BATON_HOME = tmp;
const { AgyTranslator, agyChatArgv, AgyDriver } = await import("../src/drivers/agy.ts");
const { readChatLog } = await import("../src/chat.ts");
const { DRIVERS } = await import("../src/drivers.ts");
after(() => rmSync(tmp, { recursive: true, force: true }));

const fixture = (n: string) =>
  readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("AgyTranslator: real run gives init, deltas, tool with output, full text, turn_end", () => {
  const tr = new AgyTranslator();
  const ev = fixture("agy-stream.jsonl").flatMap((m) => tr.translate(m));
  const kinds = ev.map((e) => e.t);
  assert.equal(kinds[0], "init");
  for (const k of ["text_delta", "tool_use", "tool_result", "text", "turn_end"]) assert.ok(kinds.includes(k as never), k);
  const use = ev.find((e) => e.t === "tool_use");
  const res = ev.find((e) => e.t === "tool_result");
  assert.equal(use?.t === "tool_use" && use.name, "run_command");
  assert.equal(res?.t === "tool_result" && res.id, use?.t === "tool_use" && use.id);
  assert.equal(res?.t === "tool_result" && res.isError, false);
  assert.match(res?.t === "tool_result" ? res.output : "", /hi/);
  const deltas = ev.filter((e) => e.t === "text_delta").map((e) => (e.t === "text_delta" ? e.text : "")).join("");
  const text = ev.find((e) => e.t === "text");
  assert.equal(text?.t === "text" && text.text, deltas.trim());
  const end = ev.at(-1);
  assert.deepEqual([end?.t, end?.t === "turn_end" && end.ok], ["turn_end", true]);
});

test("AgyTranslator: refused permission shows as error before turn_end; two turns in one process", () => {
  const tr = new AgyTranslator();
  const ev = fixture("agy-denied.jsonl").flatMap((m) => tr.translate(m));
  const kinds = ev.map((e) => e.t);
  assert.equal(kinds.filter((k) => k === "turn_end").length, 2);
  const i = kinds.indexOf("error");
  assert.ok(i >= 0 && kinds[i + 1] === "turn_end");
  assert.deepEqual(new AgyTranslator().translate({ event: "nope" }), []);
  assert.deepEqual(new AgyTranslator().translate(null), []);
});

test("agyChatArgv: -p carries its value, conversation and login args pass through", () => {
  const a = agyChatArgv({ model: "m", mode: "plan", conversation: "c1", args: ["--gemini_dir=/x"] });
  assert.equal(a.at(-1), "-p=");
  assert.deepEqual(a.slice(a.indexOf("--mode"), a.indexOf("--mode") + 2), ["--mode", "plan"]);
  assert.ok(a.includes("--gemini_dir=/x") && a.join(" ").includes("--conversation c1"));
  assert.ok(agyChatArgv({ mode: "yolo" }).includes("--dangerously-skip-permissions"));
  assert.ok(!agyChatArgv({ mode: "default" }).includes("--mode"));
});

test("AgyDriver: send, answer is refused, interrupt keeps the conversation, resume uses --conversation", async () => {
  const bin = path.join(tmp, "fake-agy.cjs");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(path.join(tmp, "argv.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
const rl = require("node:readline").createInterface({ input: process.stdin });
const out = (o) => console.log(JSON.stringify(o));
const cid = "CONV1";
out({ event: "init", conversation_id: cid, init: { model: "fake", permission_mode: "request-review" } });
process.on("SIGINT", () => { out({ event: "result", result: { conversation_id: cid, status: "ERROR", error: "interrupted" } }); process.exit(1); });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.event !== "user") return;
  const text = m.message.content;
  if (text === "slow") return;
  out({ event: "step_update", step_update: { conversation_id: cid, step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "echo " } });
  out({ event: "step_update", step_update: { conversation_id: cid, step_index: 1, state: "DONE", step_type: "agent_response", text_delta: text } });
  out({ event: "result", result: { conversation_id: cid, status: "SUCCESS", response: "echo " + text } });
});
`,
  );
  chmodSync(bin, 0o755);
  const s = new AgyDriver({ id: "a1", cwd: tmp, bin, args: ["--gemini_dir=/h"] });
  s.send("hi");
  await waitFor(() => s.state === "idle" && s.events.some((e) => e.t === "turn_end"));
  assert.deepEqual(s.events.filter((e) => e.t === "text").map((e) => (e.t === "text" ? e.text : "")), ["echo hi"]);
  assert.equal(s.answer(), false);
  s.send("slow");
  await waitFor(() => s.state === "working");
  assert.equal(s.interrupt(), true);
  await waitFor(() => s.state === "idle" && s.events.filter((e) => e.t === "turn_end").length === 2);
  assert.ok(!s.events.some((e) => e.t === "error"));
  s.send("again");
  await waitFor(() => s.events.filter((e) => e.t === "turn_end").length === 3);
  const argvs = readFileSync(path.join(tmp, "argv.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
  assert.ok(!argvs[0].includes("--conversation"));
  assert.ok(argvs[1].join(" ").includes("--conversation CONV1") && argvs[1].includes("--gemini_dir=/h"));
  s.close();
  const saved = readChatLog("a1");
  assert.ok(saved.every((e, i) => i === 0 || e.seq > saved[i - 1].seq));
  const again = new AgyDriver({ id: "a1", cwd: tmp, bin });
  assert.equal(again.backlog().length, saved.length);
});

test("DRIVERS registers antigravity", () => {
  assert.equal(typeof DRIVERS.antigravity, "function");
});

async function waitFor(f: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}
