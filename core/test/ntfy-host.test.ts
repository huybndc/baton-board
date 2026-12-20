import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPhone, dialogAlerts } from "../src/ntfyHost.ts";
import { chatRoute, closeAllChats } from "../src/chatRoutes.ts";
import { Mailbox } from "../src/mailbox.ts";
import { DRIVERS } from "../src/drivers.ts";
import { parseReplyChoice } from "../src/prompt.ts";
import { loadPolicy } from "../src/policy.ts";
import type { Row } from "../src/sessions.ts";
import type { Stamped } from "../src/chat.ts";

test("dialog permissions use request identity and only failed turns generate errors", () => {
  const req = { t: "permission", tool: "Bash", reqId: "r", input: { command: "cat /secret" }, toolUseId: null, at: 10, seq: 1 } as const;
  const done = { t: "permission_done", reqId: "r", at: 11, seq: 2, allow: true } as const;
  const turn = { t: "turn_end", ok: false, result: "secret", costUsd: null, at: 20, seq: 3 } as const;
  const run = (log: Stamped[]) => dialogAlerts("d", "waiting", log, 0);
  assert.deepEqual(run([req, done]), []);
  assert.deepEqual(run([req, turn]), []);
  const a = run([req])[0];
  assert.equal(a.group, "approval");
  assert.equal(a.path, "/chat/d");
  assert.notEqual(a.key, run([req, done, { ...req, seq: 3 }])[0].key);
  assert.equal(run([{ ...req, tool: "AskUserQuestion" }])[0].group, "question");
  assert.deepEqual(dialogAlerts("d", "idle", [{ ...turn, ok: true }], 0), []);
  assert.deepEqual(dialogAlerts("d", "working", [turn], 0), []);
  assert.deepEqual(dialogAlerts("d", "idle", [turn], 21), []);
  assert.equal(dialogAlerts("d", "idle", [turn], 0)[0].group, "error");
  assert.equal(dialogAlerts("d", "closed", [{ t: "error", message: "secret", at: 14, seq: 7 }], 0)[0].group, "error");
});

delete process.env.BATON_NTFY_DIGEST_MIN;
const interval = 90 * 60_000;
const row = (id: string, props: Partial<Row>): Row => ({
  id, live: true, attention: null, archived: false, title: "secret", tail: ["secret"], agent: "claude",
  state: "idle", accountId: null, cwd: "/secret", onScreen: false, unplaced: false, idleSeconds: 1,
  createdAt_ms: 1, activityAt_ms: 2, pinIndex: null, interactiveMenu: false, archivedAt_ms: null, ...props,
});

test("fake fetch without a board tab: deep links, no command/title/plan leaks, restart and quota recovery", async t => {
  const root = mkdtempSync(join(tmpdir(), "baton-push-"));
  const old = process.env.BATON_HOME;
  process.env.BATON_HOME = root;
  t.after(() => {
    if (old === undefined) delete process.env.BATON_HOME;
    else process.env.BATON_HOME = old;
    rmSync(root, { recursive: true, force: true });
  });
  const head = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const worker = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const chat = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  const calls: { priority: number; title: string; message: string; click: string; actions: { url: string }[] }[] = [];
  const fake: typeof fetch = async (_, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response();
  };
  const rows = [row(head, { role: "head", state: "waiting" }), row(worker, { level: 2, attention: "approval", tail: ["$ cat /secret", "Waiting for your approval"] })];
  let phone = createPhone(fake, 0);
  const scan = (now: number) => phone.scan({ rows, policy: loadPolicy() }, now);
  await scan(1);
  assert.equal(calls.length, 0);
  mkdirSync(join(root, "chat"));
  mkdirSync(join(root, "plans"));
  writeFileSync(join(root, "chat", chat + ".meta.json"), JSON.stringify({ id: chat, role: "head" }));
  const plan = (answer: string | null) => writeFileSync(join(root, "plans", chat + ".json"), JSON.stringify({
    title: "secret", waves: [], decisions: [{ id: "q", question: "/secret", suggest: "secret", answer }],
  }));
  const policy = (percent: number) => writeFileSync(join(root, "baton-policy.json"), JSON.stringify({
    ntfy: { ntfyTopic: "mock" }, agents: { antigravity: { manualPercent: percent }, codex: { standby: true } },
  }));
  policy(0);
  phone.onReport(worker, true);
  await scan(10);
  assert.equal(calls.length, 0);
  await scan(60_010);
  assert.equal(calls.length, 0);
  plan(null);
  phone.onReport(head, true);
  phone = createPhone(fake, 60_010); // restart between acceptance and the next scan
  await scan(60_011);
  const base = "http://127.0.0.1:6856";
  await scan(interval + 9);
  assert.equal(calls.length, 0);
  await Promise.all([scan(interval + 10), scan(interval + 10)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, "Baton - Còn 3 việc chờ bạn");
  assert.match(calls[0].message, /aaaaaaaa - .*đã đạt/);
  assert.match(calls[0].message, /bbbbbbbb - .*duyệt/);
  assert.match(calls[0].message, /cccccccc - .*trả lời/);
  assert.equal(calls[0].click, base + "/");
  phone = createPhone(fake, interval + 100);
  plan("answered");
  rows[0].state = "working";
  rows[1] = row(worker, { attention: "quota", agent: "antigravity" });
  policy(100);
  await scan(interval + 200);
  await scan(2 * interval + 10);
  assert.equal(calls.length, 1);
  await scan(2 * interval + 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].click, base + "/session/" + worker + "?tab=terminal");
  assert.match(calls[1].message, /antigravity/);
  policy(0);
  await scan(3 * interval + 200);
  assert.equal(calls.length, 2);
  phone.onReport(chat, false);
  await scan(4 * interval);
  await scan(5 * interval);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].click, base + "/chat/" + chat);
  assert.match(calls[2].message, /cần sửa/);
  assert.deepEqual(calls.map(c => c.priority), [3, 3, 3]);
  for (const msg of calls) {
    assert.match(msg.title, /^Baton - /);
    assert.equal(msg.actions[0].url, msg.click);
    assert.doesNotMatch(JSON.stringify(msg), /secret|cat |eClass/);
  }
  assert.doesNotMatch(readFileSync(join(root, "ntfy-state.json"), "utf8"), /secret|cat |mock/);
});

test("C4 importing an unfinished terminal turn into a reopened dialog is not a second failure", async () => {
  const { terminalEvents } = await import("../src/terminalTurns.ts");
  const line = JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "task" }] } });
  const imported = terminalEvents("codex", [line]).map((event, i) => ({ ...event, seq: i + 1, at: 10, sourceTerminal: "terminal" }));
  assert.equal(imported.at(-1)?.t, "turn_end");
  assert.deepEqual(dialogAlerts("dialog", "idle", imported, 0), []);
  const failure = { t: "error", message: "new turn failed", seq: 3, at: 20 } as const;
  assert.equal(dialogAlerts("dialog", "idle", [...imported, failure], 0)[0].group, "error");
});

test("only supervised questions go quiet, never a blocked command, error or the head's own decision", async t => {
  const root = mkdtempSync(join(tmpdir(), "baton-supervised-"));
  const old = process.env.BATON_HOME;
  const original = DRIVERS.copilot;
  process.env.BATON_HOME = root;
  t.after(() => {
    closeAllChats();
    DRIVERS.copilot = original;
    if (old === undefined) delete process.env.BATON_HOME;
    else process.env.BATON_HOME = old;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "chat"));
  mkdirSync(join(root, "plans"));
  writeFileSync(join(root, "baton-policy.json"), JSON.stringify({ ntfy: { ntfyTopic: "mock" } }));
  const head = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const lead = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const child = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  const openedBy = (sessionId: string) => ({ agent: "copilot", sessionId });
  const box = parseReplyChoice("────────────\nWhich one?\n❯ 1. A\n  2. B")!;
  const rows = [
    row(head, { level: 1, state: "working" }),
    row(lead, { level: 2, openedBy: openedBy(head), attention: "approval", prompt: box }),
    row("error", { level: 2, openedBy: openedBy(head), attention: "error" }),
    row("cmd", { level: 2, openedBy: openedBy(head), attention: "approval", tail: ["Waiting for your approval"] }),
  ];
  DRIVERS.copilot = ({id,cwd}) => ({
    id, cwd, state: id === head ? "working" : "waiting", subscribe: () => () => {}, notice(){}, send(){}, close(){}, answer: () => false, interrupt: () => false,
    backlog: () => [{ t: "permission", tool: "request_user_input", reqId: "ask", input: {}, toolUseId: null, at: 1, seq: 1 }],
  });
  writeFileSync(join(root,"chat",child + ".meta.json"), JSON.stringify({
    id: child, cwd: root, agent: "copilot", level: 3, openedBy: openedBy(lead),
  }));
  chatRoute("GET", "/api/chat/sessions/" + child, {});
  const plan = (id: string) => writeFileSync(join(root, "plans", id + ".json"), JSON.stringify({
    title: "Plan", waves: [], decisions: [{ id: "q", question: "Next?", suggest: "Yes", answer: null }],
  }));
  plan(child);
  const calls: { title: string; message: string; priority: number; click: string }[] = [];
  const phone = createPhone(async (_, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response();
  }, 0);
  const mailbox = new Mailbox();
  t.after(() => mailbox.close());
  const scan = (now: number) => phone.scan({ rows, policy: loadPolicy(), mailbox }, now);
  phone.onReport(lead, true);
  phone.onReport(head, true);
  await scan(0);
  await scan(interval);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, "Baton - Còn 2 việc chờ bạn");
  assert.match(calls[0].message, /lỗi/);
  assert.match(calls[0].message, /duyệt/);
  rows.splice(2);
  plan(head);
  await scan(interval + 1);
  await scan(2 * interval + 1);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].click.endsWith(head + "?tab=chat"));
  rows.shift();
  writeFileSync(join(root, "chat", head + ".meta.json"), JSON.stringify({
    id: head, cwd: root, agent: "copilot", role: "head", openedBy: openedBy("external"),
  }));
  chatRoute("GET", "/api/chat/sessions/" + head, {});
  rmSync(join(root, "plans", head + ".json"));
  await scan(3 * interval);
  assert.equal(calls.length, 2, "dialog head watches both levels");
  rows[0].openedBy = openedBy("external");
  mailbox.receive("external", "listen", 3 * interval);
  await scan(3 * interval + 1);
  await scan(4 * interval);
  assert.equal(calls.length, 2, "start the clock only after supervision ends");
  await scan(5 * interval);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].title, "Baton - Còn 3 việc chờ bạn");
  assert.deepEqual(calls.map(c => c.priority), [3, 3, 3]);
  mailbox.receive("external", "hook", 6 * interval);
  await scan(6 * interval + 1);
  assert.equal(calls.length, 3);
});

test("fake clock drops answered, approved, recovered, closed and skipped items before delivery", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const root = mkdtempSync(join(tmpdir(), "baton-digest-"));
  const old = process.env.BATON_HOME;
  process.env.BATON_HOME = root;
  t.after(() => {
    if (old === undefined) delete process.env.BATON_HOME;
    else process.env.BATON_HOME = old;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, "baton-policy.json"), JSON.stringify({ ntfy: { ntfyTopic: "mock" } }));
  const head = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const chat = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  mkdirSync(join(root, "chat"));
  const close = (closed: boolean) => writeFileSync(join(root, "chat", chat + ".meta.json"), JSON.stringify({ id: chat, role: "head", closed }));
  close(false);
  const rows = [
    row(head, { role: "head", state: "waiting" }),
    row("cmd", { attention: "approval", tail: ["Waiting for your approval"] }),
    row("error", { attention: "error" }),
    row("question", { attention: "approval", prompt: parseReplyChoice("────────────\nWhich one?\n❯ 1. A\n  2. B") }),
  ];
  const calls: string[] = [];
  const phone = createPhone(async (_, init) => { calls.push(String(init?.body)); return new Response(); });
  const boards: {head: string; state: "ready" | "skipped" | "accepted"}[] = [{head, state: "ready"}, {head: chat, state: "ready"}];
  const scan = () => phone.scan({ rows, policy: loadPolicy(), boards });
  phone.onReport(head, false);
  phone.onReport(chat, false);
  await scan();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(interval - 1);
  await scan();
  assert.equal(calls.length, 0);
  rows[1] = row("cmd", {});
  rows[2].attention = null;
  rows.pop();
  boards[0].state = "skipped";
  close(true);
  t.mock.timers.tick(1);
  await scan();
  t.mock.timers.tick(interval);
  await scan();
  assert.deepEqual(calls, []);

  // Only the waiting head has a completion to see. An idle head has moved on.
  phone.onReport(head, true);
  boards[0].state = "accepted";
  await scan();
  rows[0].state = "idle";
  t.mock.timers.tick(interval);
  await scan();
  assert.deepEqual(calls, []);

  process.env.BATON_NTFY_DIGEST_MIN = "60";
  t.after(() => { delete process.env.BATON_NTFY_DIGEST_MIN; });
  rows[2].attention = "error";
  await scan();
  t.mock.timers.tick(60 * 60_000 - 1);
  await scan();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await scan();
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0]).priority, 3);

  // The head can be working on something else while the board awaits Huy.
  rows[2].attention = null;
  rows[0].state = "working";
  boards[0].state = "ready";
  phone.onReport(head, false);
  await scan();
  t.mock.timers.tick(60 * 60_000);
  await scan();
  assert.equal(calls.length, 2);
  assert.match(JSON.parse(calls[1]).message, /cần sửa/);
  boards[0].state = "skipped";
  t.mock.timers.tick(60 * 60_000);
  await scan();
  assert.equal(calls.length, 2);
});
