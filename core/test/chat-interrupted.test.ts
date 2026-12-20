// A chat turn cut off by a core restart (the 4-12 report: sidebar said "xong" while the chat said "Đang làm").
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-chat-int-"));
const bin = path.join(tmp, "bin");
mkdirSync(bin);
process.env.BATON_HOME = tmp;
process.env.PATH = `${bin}:${process.env.PATH}`;
const routesUrl = pathToFileURL(path.resolve(import.meta.dirname, "../src/chatRoutes.ts")).href;
const { chatRoute, chatStream, chatState, closeAllChats } = await import(routesUrl);
const { readChatLog } = await import("../src/chat.ts");
after(() => {
  closeAllChats();
  rmSync(tmp, { recursive: true, force: true });
});

// Fake `claude`: what it does with a user message is read from <tmp>/mode; every start is counted.
writeFileSync(
  path.join(bin, "claude"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const dir = ${JSON.stringify(tmp)};
fs.appendFileSync(dir + "/starts", "x");
if (process.argv.includes("--session-id")) fs.writeFileSync(dir + "/argv-" + process.argv[process.argv.indexOf("--session-id") + 1], JSON.stringify(process.argv.slice(2)));
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("close", () => process.exit(0));
const out = (o) => console.log(JSON.stringify(o));
const pm = process.argv[process.argv.indexOf("--permission-mode") + 1];
out({ type: "system", subtype: "init", session_id: "S", model: "fake", permissionMode: pm });
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.type === "control_request" && m.request.subtype === "apply_flag_settings")
    return out({type:"control_response",response:{request_id:m.request_id,subtype:"success"}});
  if (m.type === "control_response") {
    out({ type: "result", subtype: "success", result: JSON.stringify(m.response.response) });
    return;
  }
  if (m.type !== "user") return;
  const mode = fs.readFileSync(dir + "/mode", "utf8").trim();
  if (mode === "bash") out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "sleep 600" } }] } });
  if (mode === "perm") out({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf build" } } });
  if (mode === "ask") out({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{question:"Máy nào?"}, {question:"Màu nào?"}] } } });
  if (mode === "slow") {
    const poll = setInterval(() => {
      if (fs.readFileSync(dir + "/mode", "utf8").trim() !== "ok") return;
      clearInterval(poll);
      out({ type: "result", subtype: "success", is_error: false, result: "first done" });
    }, 10);
  }
  if (mode === "ok") {
    out({ type: "assistant", message: { content: [{ type: "text", text: "đã xong" }] } });
    out({ type: "result", subtype: "success", is_error: false, result: "đã xong", total_cost_usd: 0 });
  }
});
`,
);
chmodSync(path.join(bin, "claude"), 0o755);

// A separate core process that starts a turn, says "ready" once the turn is live, then waits to be killed.
const child = path.join(tmp, "core-child.ts");
writeFileSync(
  child,
  `const { chatRoute } = await import(${JSON.stringify(routesUrl)});
const id = process.argv[2], want = process.argv[3];
chatRoute("POST", "/api/chat/sessions/" + id + "/messages", { text: "chạy lệnh" });
const t = setInterval(() => { if (chatRoute("GET", "/api/chat/sessions/" + id, {}).state === want) { clearInterval(t); console.log("ready"); } }, 20);
setInterval(() => {}, 1000);
`,
);

const waitFor = async (ok: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const starts = (): number => (existsSync(path.join(tmp, "starts")) ? readFileSync(path.join(tmp, "starts"), "utf8").length : 0);

function newChat(): string {
  const id = randomUUID();
  mkdirSync(path.join(tmp, "chat"), { recursive: true });
  writeFileSync(path.join(tmp, "chat", `${id}.meta.json`), JSON.stringify({ id, agent: "claude", cwd: tmp, model: null, mode: "default", title: null, account: null, home: null, createdAt: Date.now() }));
  return id;
}

/** Runs one turn in a child core and SIGKILLs it mid-turn, the way a restart does. */
async function cutOff(id: string, mode: string, want: string): Promise<void> {
  writeFileSync(path.join(tmp, "mode"), mode);
  const p = spawn(process.execPath, [child, id, want], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  p.stdout.on("data", (c: Buffer) => (out += c.toString()));
  await waitFor(() => out.includes("ready"), 10000);
  const gone = new Promise((r) => p.on("exit", r));
  p.kill("SIGKILL");
  await gone;
}

function sse(id: string): { frames: () => string[]; close: () => void } {
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), { chunks: [] as string[], writeHead() {}, write(s: string) { this.chunks.push(s); return true; } });
  chatStream(req as never, res as never, id, 0);
  return { frames: () => res.chunks, close: () => req.emit("close") };
}
const lastStatus = (frames: string[]): string | undefined => {
  const f = frames.filter((x) => x.startsWith("event: status")).at(-1);
  return f ? JSON.parse(f.split("data: ")[1]).state : undefined;
};

test("messages sent while an agent works wait for its current turn, then arrive in order", async () => {
  const id = newChat();
  const url = `/api/chat/sessions/${id}`;
  writeFileSync(path.join(tmp, "mode"), "slow");
  chatRoute("POST", `${url}/messages`, { text: "first" });
  await waitFor(() => existsSync(path.join(tmp, "argv-" + id)));
  assert.equal(chatRoute("GET", url, {}).state, "working");
  const second = { model: "claude-sonnet-5-5", effort: "high" };
  const third = { model: "claude-haiku-5-5", effort: "low" };
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "second", settings: second }), { ok: true, queued: true });
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "third", settings: third }), { ok: true, queued: true });
  const sent = () => readChatLog(id).flatMap(e => e.t === "user" ? [e.text] : []);
  assert.deepEqual(sent(), ["first"]);
  writeFileSync(path.join(tmp, "mode"), "ok");
  await waitFor(() => sent().length === 3 && chatRoute("GET", url, {}).state === "idle");
  assert.deepEqual(sent(), ["first", "second", "third"]);
  assert.deepEqual(readChatLog(id).flatMap(e => e.t === "turn_settings" ? [e.settings] : []), [second, third]);
  assert.equal(chatRoute("GET", url, {}).effort, third.effort);
});

// Weak mobile network (19/12): the reply to a message was lost, Huy pressed Gửi again, the agent got it twice.
test("a message resent with the same clientId reaches the agent once, idle or queued", async () => {
  const id = newChat();
  const url = `/api/chat/sessions/${id}`;
  writeFileSync(path.join(tmp, "mode"), "slow");
  chatRoute("POST", `${url}/messages`, { text: "một", clientId: "c-1" });
  await waitFor(() => existsSync(path.join(tmp, "argv-" + id)));
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "một", clientId: "c-1" }), { ok: true, duplicate: true });
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "hai", clientId: "c-2" }), { ok: true, queued: true });
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "hai", clientId: "c-2" }), { ok: true, duplicate: true });
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "ba" }), { ok: true, queued: true });
  assert.deepEqual(await chatRoute("POST", `${url}/messages`, { text: "ba" }), { ok: true, queued: true }, "no clientId: old clients unchanged");
  const sent = () => readChatLog(id).flatMap(e => e.t === "user" ? [e.text] : []);
  writeFileSync(path.join(tmp, "mode"), "ok");
  await waitFor(() => sent().length === 4 && chatRoute("GET", url, {}).state === "idle");
  assert.deepEqual(sent(), ["một", "hai", "ba", "ba"]);
});

for (const [mode, live] of [["bash", "working"], ["perm", "waiting"]] as const) {
  test(`restart during a ${mode} turn: list, detail and stream all say interrupted; a real success then says idle`, async () => {
    const id = newChat();
    await cutOff(id, mode, live);
    const log = readFileSync(path.join(tmp, "chat", `${id}.jsonl`), "utf8");
    const before = starts();

    const row = chatRoute("GET", "/api/chat/sessions", {}).sessions.find((s: { id: string }) => s.id === id);
    assert.equal(row.state, "interrupted");
    const detail = chatRoute("GET", `/api/chat/sessions/${id}`, {});
    assert.equal(detail.state, "interrupted");
    assert.equal(detail.events.filter((e: { t: string }) => e.t === "state").at(-1).state, live, "the log keeps what happened");
    const s = sse(id);
    assert.equal(lastStatus(s.frames()), "interrupted");
    assert.equal(readFileSync(path.join(tmp, "chat", `${id}.jsonl`), "utf8"), log, "reading does not write to the chat");
    assert.equal(starts(), before, "nothing is re-run on its own");

    writeFileSync(path.join(tmp, "mode"), "ok");
    assert.deepEqual(chatRoute("POST", `/api/chat/sessions/${id}/messages`, { text: "làm tiếp" }), { ok: true });
    assert.equal(chatRoute("GET", `/api/chat/sessions/${id}`, {}).state, "working");
    await waitFor(() => chatRoute("GET", `/api/chat/sessions/${id}`, {}).state === "idle");
    assert.equal(lastStatus(s.frames()), "idle");
    assert.equal(readChatLog(id).filter((e) => e.t === "turn_end").length, 1);
    s.close();
  });
}

// Huy 4/12: chats saved before auto existed say "default" only because nothing else could be picked.
test("an old chat saved as default runs in auto when reopened; a new chat keeps the mode it names", async () => {
  writeFileSync(path.join(tmp, "mode"), "ok");
  const initMode = async (id: string): Promise<string> => {
    await waitFor(() => readChatLog(id).some((e) => e.t === "init"));
    return (readChatLog(id).find((e) => e.t === "init") as { permissionMode: string }).permissionMode;
  };
  const old = newChat();
  assert.equal(chatRoute("GET", `/api/chat/sessions/${old}`, {}).mode, "auto");
  chatRoute("POST", `/api/chat/sessions/${old}/messages`, { text: "làm tiếp" });
  assert.equal(await initMode(old), "auto");

  const made = chatRoute("POST", "/api/chat/sessions", { cwd: tmp, mode: "default", prompt: "chào" }).sessionId;
  assert.equal(chatRoute("GET", `/api/chat/sessions/${made}`, {}).mode, "default");
  assert.equal(await initMode(made), "default");
  const auto = chatRoute("POST", "/api/chat/sessions", { cwd: tmp, prompt: "chào" }).sessionId;
  assert.equal(await initMode(auto), "auto");
});

test("new Claude dialogs pass the selected model and effort to the streaming process", async () => {
  writeFileSync(path.join(tmp, "mode"), "ok");
  for (const options of [{}, { model: "haiku", effort: "high" }]) {
    const id = chatRoute("POST", "/api/chat/sessions", { cwd: tmp, prompt: "hi", ...options }).sessionId;
    await waitFor(() => existsSync(path.join(tmp, "argv-" + id)));
    const args = JSON.parse(readFileSync(path.join(tmp, "argv-" + id), "utf8")) as string[];
    assert.equal(args[args.indexOf("--model") + 1], options.model ?? "claude-opus-5-5");
    assert.equal(args[args.indexOf("--effort") + 1], options.effort ?? "medium");
    assert.equal(chatRoute("GET", "/api/chat/sessions/" + id, {}).model, options.model ?? "claude-opus-5-5");
  }
});

test("chatState: only a live driver is busy; no confirmed success is interrupted", () => {
  const ev = (...ts: object[]) => ts.map((t, i) => ({ ...t, seq: i + 1, at: 0 })) as never[];
  const user = { t: "user", text: "x" };
  const ok = { t: "turn_end", ok: true, costUsd: null, result: "" };
  const fail = { t: "turn_end", ok: false, costUsd: null, result: "" };
  const working = { t: "state", state: "working" };
  assert.equal(chatState(undefined, ev()), "idle");
  assert.equal(chatState(undefined, ev(user, working)), "interrupted");
  assert.equal(chatState("idle", ev(user, working)), "interrupted");
  assert.equal(chatState("closed", ev(user, working)), "interrupted");
  assert.equal(chatState("working", ev(user, working)), "working");
  assert.equal(chatState("waiting", ev(user)), "waiting");
  assert.equal(chatState(undefined, ev(user, fail)), "interrupted");
  assert.equal(chatState(undefined, ev(user, ok, working)), "idle");
  assert.equal(chatState("closed", ev(user, ok)), "closed");
  assert.equal(chatState(undefined, ev(user, fail, user, ok)), "idle");
});

test("a live structured approval reports the original command and available decisions", async () => {
  const id = newChat();
  writeFileSync(path.join(tmp, "mode"), "perm");
  chatRoute("POST", `/api/chat/sessions/${id}/messages`, { text: "test" });
  await waitFor(() => chatRoute("GET", `/api/chat/sessions/${id}`, {}).state === "waiting");
  const { chatApproval } = await import(routesUrl);
  const notice = chatApproval(id);
  assert.ok(notice.detail.includes("rm -rf build"));
  assert.ok(notice.detail.includes("Cho phép"));
  assert.ok(notice.detail.includes("Từ chối"));
  assert.equal(notice.path, `/chat/${id}`);
  chatRoute("POST", `/api/chat/sessions/${id}/permission`, {reqId:"r1",allow:false});
  assert.equal(chatApproval(id), null);
});

test("detail and live status show the FIFO on enqueue, reconnect and dispatch", async t => {
  const id = newChat();
  const url = `/api/chat/sessions/${id}`;
  writeFileSync(path.join(tmp, "mode"), "slow");
  chatRoute("POST", url + "/messages", { text: "first" });
  await waitFor(() => readChatLog(id).some(e => e.t === "init"));
  const stream = sse(id);
  t.after(stream.close);
  const statuses = (source = stream) => source.frames().filter(f => f.startsWith("event: status"))
    .map(f => JSON.parse(f.split("data: ")[1]));
  function check(snapshot: ReturnType<typeof chatRoute>, expected: string[]) {
    assert.equal(snapshot.queuedCount, expected.length);
    assert.deepEqual(snapshot.queued, expected);
  }
  check(statuses().at(-1), []);
  chatRoute("POST", url + "/messages", { text: "second" });
  check(statuses().at(-1), ["second"]);
  chatRoute("POST", url + "/messages", { text: "third" });
  check(chatRoute("GET", url, {}), ["second", "third"]);
  const reconnect = sse(id);
  t.after(reconnect.close);
  check(statuses(reconnect).at(-1), ["second", "third"]);
  const start = statuses().length;
  writeFileSync(path.join(tmp, "mode"), "ok");
  await waitFor(() => readChatLog(id).filter(e => e.t === "turn_end").length === 3);
  // Both turn_end (still working) and the following state event carry status.
  assert.deepEqual(statuses().slice(start).map(s => [s.state, s.queuedCount, s.queued]), [
    ["working", 2, ["second", "third"]], ["idle", 2, ["second", "third"]],
    ["working", 1, ["third"]], ["working", 1, ["third"]], ["idle", 1, ["third"]],
    ["working", 0, []], ["working", 0, []], ["idle", 0, []],
  ]);
  check(chatRoute("GET", url, {}), []);
  check(statuses().at(-1), []);
});

test("waiting queue previews stay bounded, stop clears them immediately", async t => {
  const id = newChat();
  const url = `/api/chat/sessions/${id}`;
  writeFileSync(path.join(tmp, "mode"), "perm");
  chatRoute("POST", url + "/messages", { text: "first" });
  await waitFor(() => chatRoute("GET", url, {}).state === "waiting");
  const stream = sse(id);
  t.after(stream.close);
  const status = () => JSON.parse(stream.frames().findLast(f => f.startsWith("event: status"))!.split("data: ")[1]);
  for (let i = 0; i < 20; i++) chatRoute("POST", url + "/messages", { text: "x".repeat(500) });
  assert.throws(() => chatRoute("POST", url + "/messages", { text: "extra" }), { status: 409 });
  assert.equal(status().queuedCount, 20);
  assert.equal(status().queued[0], "x".repeat(80));
  chatRoute("POST", url + "/interrupt", {});
  assert.deepEqual(status().queued, []);
  assert.equal(chatRoute("GET", url, {}).queuedCount, 0);
});

for (const mode of ["ask", "perm", "deny", "invalid"]) {
  test(`permission answers through Claude stdio - ${mode}`, async () => {
    const id = newChat();
    const url = `/api/chat/sessions/${id}`;
    writeFileSync(path.join(tmp, "mode"), mode === "perm" ? "perm" : "ask");
    chatRoute("POST", url + "/messages", { text: "test" });
    await waitFor(() => chatRoute("GET", url, {}).state === "waiting");
    const answers = { "Máy nào?": "Laptop", "Màu nào?": "Xanh" };
    const reply = (answers: unknown) => chatRoute("POST", url + "/permission", { reqId:"r1", allow:mode !== "deny", answers });
    if (mode === "invalid") {
      for (const bad of [null, [], "x", { a: 1 }]) assert.throws(() => reply(bad), { status: 400 });
      assert.equal(chatRoute("GET", url, {}).state, "waiting");
    }
    reply(answers);
    await waitFor(() => readChatLog(id).some(e => e.t === "turn_end"));
    const end = readChatLog(id).find(e => e.t === "turn_end")!;
    const result = JSON.parse(end.result);
    assert.equal(result.behavior, mode === "deny" ? "deny" : "allow");
    if (mode === "deny") assert.equal(result.updatedInput, undefined);
    else if (mode === "perm") assert.deepEqual(result.updatedInput, { command:"rm -rf build" });
    else assert.deepEqual(result.updatedInput, { questions:[{question:"Máy nào?"}, {question:"Màu nào?"}], answers });
  });
}
