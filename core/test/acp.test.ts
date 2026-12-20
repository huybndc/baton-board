import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-acp-"));
process.env.BATON_HOME = tmp;
const { translateAcpUpdate, translateAcpPermission, pickOption, AcpSession } = await import("../src/drivers/acp.ts");
const { DRIVERS } = await import("../src/drivers.ts");
after(() => rmSync(tmp, { recursive: true, force: true }));

test("translate: real Copilot reject run gives tool_use, permission, failed tool_result, text", () => {
  const msgs = readFileSync(new URL("./fixtures/copilot-acp-reject.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const ev = msgs.filter((m) => m.method === "session/update").flatMap((m) => translateAcpUpdate(m.params.update));
  const kinds = ev.map((e) => e.t);
  for (const k of ["text_delta", "tool_use", "tool_result"]) assert.ok(kinds.includes(k as never), k);
  const use = ev.find((e) => e.t === "tool_use");
  assert.equal(use?.t === "tool_use" && use.name, "Bash");
  const res = ev.find((e) => e.t === "tool_result");
  assert.equal(res?.t === "tool_result" && res.isError, true);
  const req = msgs.find((m) => m.method === "session/request_permission");
  const perm = translateAcpPermission(req.id, req.params);
  assert.deepEqual([perm?.t, perm?.t === "permission" && perm.reqId, perm?.t === "permission" && perm.tool], ["permission", "0", "Bash"]);
  assert.equal(pickOption(req.params.options, true), "allow_once");
  assert.equal(pickOption(req.params.options, false), "reject_once");
  const once = {optionId:"once", kind:"allow_once"};
  const session = {optionId:"current", kind:"allow_always", name:"Allow for this session"};
  assert.equal(pickOption([once, session], true), "current");
  assert.equal(pickOption([once, {optionId:"always", kind:"allow_always"}], true), "once");
  assert.equal(pickOption([{optionId:"always", kind:"allow_always"}], true), undefined);
  assert.equal(pickOption([once, {optionId:"session", kind:"allow_session"}], true), "session");
  assert.equal(pickOption([], false), undefined);
  assert.deepEqual(translateAcpUpdate({ sessionUpdate: "usage_update" }), []);
  assert.deepEqual(translateAcpUpdate(null), []);
});

test("translate: tool_call that arrives already completed yields use and result", () => {
  const ev = translateAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "x", title: "Read f", kind: "read", status: "completed", content: [{ type: "content", content: { type: "text", text: "body" } }] });
  assert.deepEqual(ev.map((e) => e.t), ["tool_use", "tool_result"]);
  assert.equal(ev[1].t === "tool_result" && ev[1].output, "body");
});

const fake = path.join(tmp, "fake-acp.cjs");
writeFileSync(
  fake,
  `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const upd = (sid, u) => out({ method: "session/update", params: { sessionId: sid, update: u } });
const noLoad = process.env.FAKE_NO_LOAD === "1";
let model = "m0", effort = "low";
const configs = () => [{id:"model",category:"model",currentValue:model,options:["m0","m1"].map(value=>({value,name:value}))},
  {id:"effort",category:"thought_level",currentValue:effort,options:(model === "m1" ? ["high","max"] : ["low"]).map(value=>({value}))}];
let permResolve = null, cancelled = null, cur = "S1";
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: !noLoad } } });
  if (m.method === "session/new") { cur = "S" + (process.env.FAKE_N || "1"); return out({ id: m.id, result: { sessionId: cur, configOptions:configs(), models: { currentModelId: "m0" }, modes: { currentModeId: "agent", availableModes: [{ id: "x#plan" }] } } }); }
  if (m.method === "session/load") {
    if (m.params.sessionId === "BAD") return out({ id: m.id, error: { code: -32602, message: "no such session" } });
    cur = m.params.sessionId;
    upd(cur, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAY" } });
    return out({ id: m.id, result: {} });
  }
  if (m.method === "session/set_model") return out({ id: m.id, result: {} });
  if (m.method === "session/set_config_option") {
    if (m.params.configId === "model") { model = m.params.value; effort = "high"; }
    else if (m.params.configId === "effort") effort = m.params.value;
    return out({id:m.id,result:{configOptions:configs()}});
  }
  if (m.method === "session/set_mode") return out({ id: m.id, result: {} });
  if (m.method === "session/cancel") { if (cancelled) cancelled(); return; }
  if (m.method === "session/prompt") {
    const txt = m.params.prompt[0].text;
    if (txt === "settings") { upd(cur, {sessionUpdate:"agent_message_chunk",content:{type:"text",text:[cur, model, effort].join("/")}}); return out({id:m.id,result:{stopReason:"end_turn"}}); }
    if (txt === "slow") { cancelled = () => out({ id: m.id, result: { stopReason: "cancelled" } }); return; }
    if (txt === "load?") { upd(cur, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sid=" + cur } }); return out({ id: m.id, result: { stopReason: "end_turn" } }); }
    upd(cur, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "before " } });
    upd(cur, { sessionUpdate: "tool_call", toolCallId: "t1", title: "ls", kind: "execute", status: "pending", rawInput: { command: "ls" } });
    out({ id: 77, method: "session/request_permission", params: { sessionId: cur, toolCall: { toolCallId: "t1", title: "ls", kind: "execute", rawInput: { command: "ls" } }, options: [{ optionId: "ok1", kind: "allow_once", name: "Allow" }, { optionId: "no1", kind: "reject_once", name: "Deny" }] } });
    permResolve = (r) => {
      const sel = r.outcome.optionId;
      upd(cur, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: sel === "ok1" ? "completed" : "failed", rawOutput: { message: sel } });
      upd(cur, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "got " + sel } });
      out({ id: m.id, result: { stopReason: "end_turn" } });
    };
    return;
  }
  if (m.id === 77 && permResolve) permResolve(m.result);
});
`,
);
chmodSync(fake, 0o755);

const mk = (id: string, env: Record<string, string> = {}, o: Record<string, unknown> = {}) => new AcpSession({ id, cwd: tmp, bin: fake, env, ...o }, { bin: "fake", argv: [], label: "fake" });
const texts = (s: InstanceType<typeof AcpSession>) => s.events.filter((e) => e.t === "text").map((e) => (e.t === "text" ? e.text : ""));

test("copilot is registered in DRIVERS", () => {
  assert.equal(typeof DRIVERS.copilot, "function");
});

for (const [allow, opt, ok] of [[true, "ok1", true], [false, "no1", false]] as const) {
  test(`AcpSession: permission ${allow ? "allow" : "deny"} sends optionId ${opt}`, async () => {
    const s = mk(`p-${opt}`);
    s.send("go");
    await waitFor(() => s.state === "waiting");
    assert.equal(s.answer("nope", allow), false);
    assert.equal(s.answer("77", allow), true);
    await waitFor(() => s.state === "idle");
    assert.deepEqual(texts(s), ["before ", `got ${opt}`]);
    const res = s.events.find((e) => e.t === "tool_result");
    assert.equal(res?.t === "tool_result" && res.isError, !ok);
    const kinds = s.events.map((e) => e.t).filter((t) => t !== "state" && t !== "text_delta");
    assert.deepEqual(kinds, ["user", "init", "text", "tool_use", "permission", "permission_done", "tool_result", "text", "turn_end"]);
    s.close();
  });
}

test("AcpSession: interrupt cancels a running turn and a waiting permission", async () => {
  const s = mk("c1");
  s.send("slow");
  await waitFor(() => s.events.some((e) => e.t === "init"));
  await waitFor(() => s.interrupt());
  await waitFor(() => s.state === "idle");
  const end = s.events.find((e) => e.t === "turn_end");
  assert.equal(end?.t === "turn_end" && end.ok, false);
  assert.equal(end?.t === "turn_end" && end.result, "cancelled");
  s.send("go");
  await waitFor(() => s.state === "waiting");
  assert.equal(s.interrupt(), true);
  assert.ok(s.events.some((e) => e.t === "permission_done" && e.allow === false));
  s.close();
});

test("AcpSession: restart resumes via session/load and drops replayed history", async () => {
  const a = mk("r1", { FAKE_N: "7" });
  a.send("hello");
  await waitFor(() => a.state === "waiting");
  a.answer("77", true);
  await waitFor(() => a.state === "idle");
  a.close();
  const b = mk("r1", { FAKE_N: "9" });
  b.send("load?");
  await waitFor(() => b.events.some((e) => e.t === "turn_end") && b.events.filter((e) => e.t === "turn_end").length === 2);
  assert.ok(texts(b).includes("sid=S7"));
  assert.ok(!texts(b).includes("REPLAY"));
  assert.equal(b.events.filter((e) => e.t === "init").length, 1);
  b.close();
});

test("AcpSession: failed load or no loadSession falls back to a new session with a notice", async () => {
  for (const [env, label] of [[{ FAKE_NO_LOAD: "1", FAKE_N: "2" }, "no-load"], [{ FAKE_N: "3" }, "bad-load"]] as const) {
    const id = `f-${label}`;
    const first = mk(id, { FAKE_N: label === "bad-load" ? "BAD".length.toString() : "1" });
    first.send("load?");
    await waitFor(() => first.state === "idle");
    first.close();
    if (label === "bad-load") writeFileSync(path.join(tmp, "chat", `${id}.jsonl`), readFileSync(path.join(tmp, "chat", `${id}.jsonl`), "utf8").replace(/"sessionId":"S\d"/, '"sessionId":"BAD"'));
    const b = mk(id, env);
    b.send("load?");
    await waitFor(() => b.events.filter((e) => e.t === "turn_end").length === 2);
    assert.ok(b.events.some((e) => e.t === "error" && /phiên mới/.test(e.message)), label);
    assert.equal(b.events.filter((e) => e.t === "init").length, 2, label);
    b.close();
  }
});

test("AcpSession: model and mode are applied after session/new", async () => {
  const s = mk("m1", {}, { model: "cheap", mode: "plan" });
  s.send("load?");
  await waitFor(() => s.state === "idle");
  const init = s.events.find((e) => e.t === "init");
  assert.deepEqual(init?.t === "init" && [init.model, init.permissionMode], ["cheap", "x#plan"]);
  s.close();
});

test("AcpSession: missing binary ends the turn with an error", async () => {
  const s = new AcpSession({ id: "e1", cwd: tmp, bin: "/nonexistent/acp" }, { bin: "x", argv: [], label: "x" });
  s.send("hi");
  await waitFor(() => s.events.some((e) => e.t === "turn_end"));
  assert.ok(s.events.some((e) => e.t === "error"));
  s.close();
});

async function waitFor(f: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("Copilot applies model then the new model's effort before prompting the same ACP session", async () => {
  const s = mk("acp-settings");
  try {
    s.send("settings");
    await waitFor(() => s.state === "idle");
    s.send("settings", [], { model: "m1", effort: "max" });
    await waitFor(() => s.state === "idle");
    assert.deepEqual(texts(s), ["S1/m0/low", "S1/m1/max"]);
  } finally { s.close(); }
});

for (const withPrompt of [true, false]) {
  test(`Copilot creation effort reaches the first prompt (${withPrompt ? "immediate" : "deferred"}) and later overrides persist`, async () => {
    const { chatRoute } = await import("../src/chatRoutes.ts");
    const original = DRIVERS.copilot;
    DRIVERS.copilot = (o) => new AcpSession({ ...o, bin: fake }, { bin: "fake", argv: [], label: "fake" });
    let url = "";
    try {
      const created = chatRoute("POST", "/api/chat/sessions", {
        agent: "copilot", cwd: tmp, model: "m1", effort: "max",
        ...(withPrompt ? { prompt: "settings" } : {}),
      }) as { sessionId: string };
      url = `/api/chat/sessions/${created.sessionId}`;
      const snapshot = () => chatRoute("GET", url, {}) as { state: string; effort?: string; events: { t: string; result?: string }[] };
      if (!withPrompt) chatRoute("POST", url + "/messages", { text: "settings" });
      await waitFor(() => snapshot().state === "idle" && snapshot().events.some(e => e.t === "turn_end"));
      assert.equal(snapshot().events.find(e => e.t === "turn_end")?.result, "S1/m1/max");
      assert.equal(snapshot().effort, "max");
      await chatRoute("POST", url + "/messages", { text: "settings", settings: { model: "m1", effort: "high" } });
      await waitFor(() => snapshot().events.filter(e => e.t === "turn_end").length === 2);
      chatRoute("POST", url + "/messages", { text: "settings" });
      await waitFor(() => snapshot().events.filter(e => e.t === "turn_end").length === 3);
      assert.deepEqual(snapshot().events.filter(e => e.t === "turn_end").map(e => e.result), ["S1/m1/max", "S1/m1/high", "S1/m1/high"]);
      assert.equal(snapshot().effort, "high");
    } finally {
      if (url) chatRoute("DELETE", url, {});
      DRIVERS.copilot = original;
    }
  });
}

test("Copilot refuses an unsupported initial effort before prompting", async () => {
  const s = mk("acp-initial-unsupported", {}, { model: "m1", effort: "low" });
  try {
    s.send("settings");
    await waitFor(() => s.events.some(e => e.t === "turn_end"));
    assert.ok(s.events.some(e => e.t === "turn_end" && !e.ok));
    assert.deepEqual(texts(s), []);
  } finally { s.close(); }
});

test("Copilot refuses to replace a Terminal conversation when load is unsupported", async () => {
  const id = "terminal-return";
  const first = mk(id);
  first.send("load?");
  await waitFor(() => first.state === "idle");
  first.close();
  const next = mk(id, { FAKE_NO_LOAD:"1" }, { requireResume:true });
  try {
    next.send("load?");
    await waitFor(() => next.state === "idle");
    assert.equal(next.events.filter(e => e.t === "init").length, 1);
    assert.ok(next.events.some(e => e.t === "error" && e.message.includes("Terminal")));
    assert.equal(next.events.findLast(e => e.t === "turn_end")?.ok, false);
  } finally { next.close(); }
});
