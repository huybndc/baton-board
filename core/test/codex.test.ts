import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-codex-"));
process.env.BATON_HOME = tmp;
const { translateCodex, codexApprovalPolicy, codexApprovalResponse, CodexSession } = await import("../src/drivers/codex.ts");
const { DRIVERS } = await import("../src/drivers.ts");
const { readChatLog } = await import("../src/chat.ts");
after(() => rmSync(tmp, { recursive: true, force: true }));

test("translateCodex: real app-server stream gives deltas, tool, permission, result, turn end", () => {
  const lines = readFileSync(new URL("./fixtures/codex-appserver.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean);
  const ev = lines.flatMap((l) => translateCodex(JSON.parse(l)));
  const kinds = new Set(ev.map((e) => e.t));
  for (const k of ["text_delta", "text", "tool_use", "tool_result", "permission", "turn_end"]) assert.ok(kinds.has(k as never), k);
  const cmd = ev.find((e) => e.t === "permission" && e.tool === "Bash");
  assert.deepEqual(cmd?.t === "permission" && cmd.input, { command: "/bin/bash -lc 'touch hello.txt .'", cwd: "/work" });
  assert.ok(ev.some((e) => e.t === "tool_use" && e.name === "Edit"));
  const declined = ev.find((e) => e.t === "tool_result" && e.isError);
  assert.match(declined?.t === "tool_result" ? declined.output : "", /từ chối/);
  const ends = ev.filter((e) => e.t === "turn_end");
  assert.deepEqual(ends.map((e) => e.t === "turn_end" && [e.ok, e.result]), [[true, "done"], [true, "Không thể tạo file vì hệ thống từ chối thao tác `apply_patch`."]]);
  assert.deepEqual(translateCodex({ method: "mcpServer/startupStatus/updated", params: {} }), []);
  assert.deepEqual(translateCodex({ method: "error", params: { error: { message: "x" }, willRetry: true } }), []);
  assert.deepEqual(translateCodex(null), []);
});

test("approval policy defaults to asking; responses match each request kind", () => {
  assert.equal(codexApprovalPolicy(null), "untrusted");
  assert.equal(codexApprovalPolicy("default"), "untrusted");
  assert.equal(codexApprovalPolicy("on-request"), "on-request");
  assert.deepEqual(codexApprovalResponse("item/commandExecution/requestApproval", {}, true), { decision: "acceptForSession" });
  assert.deepEqual(codexApprovalResponse("item/fileChange/requestApproval", {}, false), { decision: "decline" });
  assert.deepEqual(codexApprovalResponse("item/permissions/requestApproval", { permissions: { a: 1 } }, true), { permissions: { a: 1 }, scope: "session" });
  assert.deepEqual(codexApprovalResponse("item/permissions/requestApproval", { permissions: { a: 1 } }, false), { permissions: {} });
});

test("DRIVERS registers codex", () => {
  assert.equal(typeof DRIVERS.codex, "function");
});

const fakeBin = (name: string): string => {
  const bin = path.join(tmp, name);
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const out = (o) => console.log(JSON.stringify(o));
const T = "th-1";
let turn = 0;
let cmdReq = null;
const ask = (turnId) => {
  out({ method: "item/started", params: { item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/w", status: "inProgress" }, threadId: T, turnId } });
  out({ method: "item/commandExecution/requestApproval", id: 77, params: { threadId: T, turnId, itemId: "c1", command: "ls", cwd: "/w" } });
};
const finish = (turnId, status, text) => out({ method: "turn/completed", params: { threadId: T, turn: { id: turnId, status, error: null, items: text ? [{ type: "agentMessage", text }] : [] } } });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") out({ id: m.id, result: {} });
  else if (m.method === "model/list") out({ id: m.id, result: { data: [{model:"codex-b", displayName:"Codex B", isDefault:true, defaultReasoningEffort:"low", supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"ultra"}]}], nextCursor:null } });
  else if (m.method === "config/read") out({ id: m.id, result:{config:{model:"codex-b", model_reasoning_effort:"ultra"}} });
  else if (m.method === "thread/start" || m.method === "thread/resume") {
    if (m.method === "thread/resume" && m.params.threadId !== T) return out({ id: m.id, error: { message: "no such thread" } });
    out({ id: m.id, result: { thread: { id: T }, model: "fake", approvalPolicy: m.params.approvalPolicy } });
  } else if (m.method === "turn/start") {
    const id = "tu-" + ++turn;
    out({ id: m.id, result: { turn: { id } } });
    out({ method: "turn/started", params: { threadId: T, turn: { id } } });
    const text = m.params.input[0].text;
    if (text === "settings") { finish(id, "completed", [m.params.threadId, m.params.model, m.params.effort].join("/")); return; }
    if (text === "image") {
      const image = m.params.input[1];
      if (image?.type !== "localImage" || image.path !== "/approved/upload.png") {
        out({ method: "error", params: { error: { message: "missing localImage" } } });
        finish(id, "failed");
      } else finish(id, "completed", "image received");
      return;
    }
    if (text === "again") { out({ method: "item/agentMessage/delta", params: { delta: "re" } }); out({ method: "item/completed", params: { item: { type: "agentMessage", text: "resumed" } } }); finish(id, "completed", "resumed"); }
    else ask(id);
  } else if (m.method === "turn/interrupt") { out({ id: m.id, result: {} }); finish(m.params.turnId, "interrupted", null); }
  else if (m.id === 77) {
    const d = m.result.decision;
    out({ method: "item/completed", params: { item: { type: "commandExecution", id: "c1", command: "ls", status: d === "acceptForSession" ? "completed" : "declined", exitCode: d === "acceptForSession" ? 0 : null, aggregatedOutput: d === "acceptForSession" ? "a.txt" : null } } });
    out({ method: "item/completed", params: { item: { type: "agentMessage", text: d } } });
    finish("tu-" + turn, "completed", d);
  }
});
`,
  );
  chmodSync(bin, 0o755);
  return bin;
};

test("approval respects offered decisions without saving an exec policy", () => {
  const command = "item/commandExecution/requestApproval";
  assert.deepEqual(codexApprovalResponse(command, {availableDecisions:["accept", "acceptForSession"]}, true), {decision:"acceptForSession"});
  assert.deepEqual(codexApprovalResponse(command, {availableDecisions:["accept", {acceptWithExecpolicyAmendment:{}}, "cancel"]}, true), {decision:"accept"});
  assert.deepEqual(codexApprovalResponse("item/fileChange/requestApproval", {}, true), {decision:"acceptForSession"});
});

test("CodexSession: allow, deny, interrupt, and resume after restart", async (t) => {
  const bin = fakeBin("fake-codex.cjs");
  const s = new CodexSession({ id: "cx1", cwd: tmp, bin });
  t.after(() => s.close());
  s.send("go");
  await waitFor(() => s.state === "waiting");
  const init = s.events.find((e) => e.t === "init");
  assert.deepEqual(init?.t === "init" && [init.sessionId, init.permissionMode], ["th-1", "untrusted"]);
  assert.equal(s.answer("nope", true), false);
  assert.equal(s.answer("77", true), true);
  await waitFor(() => s.state === "idle");
  assert.deepEqual(s.events.filter((e) => e.t === "text").map((e) => (e.t === "text" ? e.text : "")), ["acceptForSession"]);
  assert.ok(s.events.some((e) => e.t === "tool_result" && !e.isError && e.output === "a.txt"));

  s.send("go2");
  await waitFor(() => s.state === "waiting");
  assert.equal(s.answer("77", false), true);
  await waitFor(() => s.state === "idle");
  assert.ok(s.events.some((e) => e.t === "tool_result" && e.isError));

  s.send("go3");
  await waitFor(() => s.state === "waiting");
  assert.equal(s.interrupt(), true);
  await waitFor(() => s.state === "idle");
  const end = s.events.filter((e) => e.t === "turn_end").at(-1);
  assert.deepEqual(end?.t === "turn_end" && [end.ok, end.result], [false, "interrupted"]);
  assert.ok(s.events.some((e) => e.t === "permission_done" && !e.allow && e.reqId === "77"));
  assert.equal(s.interrupt(), false);
  s.close();

  const s2 = new CodexSession({ id: "cx1", cwd: tmp, bin });
  s2.send("again");
  await waitFor(() => s2.events.some((e) => e.t === "turn_end" && e.result === "resumed"));
  assert.equal(s2.events.filter((e) => e.t === "init").length, 1);
  assert.ok(!s2.events.some((e) => e.t === "error"));
  s2.close();
  const saved = readChatLog("cx1");
  assert.ok(saved.every((e, i) => i === 0 || e.seq > saved[i - 1].seq));
});

test("CodexSession: a failing handshake surfaces as error and returns to idle", async () => {
  const bin = fakeBin("fake-codex2.cjs");
  mkdirSync(path.join(tmp, "chat"), { recursive: true });
  writeFileSync(path.join(tmp, "chat", "cx2.jsonl"), JSON.stringify({ t: "init", sessionId: "gone", model: "", permissionMode: "", seq: 1, at: 1 }) + "\n");
  const s3 = new CodexSession({ id: "cx2", cwd: tmp, bin });
  s3.send("hi");
  await waitFor(() => s3.events.some((e) => e.t === "error"));
  assert.match(s3.events.find((e) => e.t === "error")?.["message" as never] ?? "", /no such thread/);
  await waitFor(() => s3.state === "idle");
  s3.close();
});

test("CodexSession sends an attachment as native turn input", async () => {
  const s = new CodexSession({ id: "cx-image", cwd: tmp, bin: fakeBin("fake-codex-image.cjs") });
  try {
    s.send("image", ["/approved/upload.png"]);
    await waitFor(() => s.events.some(e => e.t === "turn_end"));
    assert.ok(s.events.some(e => e.t === "turn_end" && e.ok && e.result === "image received"));
  } finally {
    s.close();
  }
});

async function waitFor(f: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("Codex discovers account settings without opening a thread and sends model and effort on turn/start", async () => {
  const s = new CodexSession({ id: "cx-turn", cwd: tmp, bin: fakeBin("turn-codex.cjs") });
  try {
    const options = await s.dialogOptions();
    assert.deepEqual(options.current, { model: "codex-b", effort: "ultra" });
    assert.deepEqual(options.models[0].efforts, ["low", "ultra"]);
    assert.equal(s.events.length, 0);
    s.send("settings", [], options.current);
    await waitFor(() => s.state === "idle");
    assert.ok(s.events.some(e => e.t === "turn_end" && e.result === "th-1/codex-b/ultra"));
  } finally { s.close(); }
});
