import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("board stream protects remote access and invalidates live data without sending content", async t => {
  const home = mkdtempSync(join(tmpdir(), "baton-events-"));
  process.env.BATON_HOME = home;
  process.env.BATON_LOGIN_CHECKS = "off";
  process.env.BATON_TMUX_SOCKET = "baton-events-" + randomUUID();
  process.env.PATH = home + ":/usr/bin:/bin";
  const tmux = await import("../src/tmux.ts");
  const { createServer, newConductor } = await import("../src/server.ts");
  const { closeAllChats } = await import("../src/chatRoutes.ts");
  const conductor = newConductor();
  const server = createServer({ conductor }).listen(0, "127.0.0.1");
  t.after(() => {
    closeAllChats();
    server.closeAllConnections();
    server.close();
    tmux.tmux(["kill-server"]);
    rmSync(home, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/api/";
  const url = base + "events";
  assert.equal((await fetch(url, { headers: { "x-forwarded-for": "192.0.2.1" } })).status, 401);
  const res = await fetch(url, { headers: { "accept-encoding": "gzip, br" }, signal: AbortSignal.timeout(10_000) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/event-stream/);
  assert.equal(res.headers.get("content-encoding"), null);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function until(...topics: string[]) {
    const wanted = new Set(topics);
    while (wanted.size) {
      while (!buffer.includes("\n\n")) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        buffer += chunk.value;
      }
      const end = buffer.indexOf("\n\n");
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!frame.startsWith("data: ")) continue;
      const payload = JSON.parse(frame.slice(6));
      assert.deepEqual(Object.keys(payload), ["topics"]);
      assert.doesNotMatch(frame, /PRIVATE/);
      for (const topic of payload.topics) wanted.delete(topic);
    }
  }
  const id = randomUUID();
  const name = "mt-" + id;
  assert.ok(tmux.tmux(["new-session", "-d", "-s", name, "echo 'Working (esc to interrupt)'; read x; echo 'PRIVATE Enter to confirm'; read y"]).ok);
  await until("sessions");
  assert.ok(tmux.tmux(["send-keys", "-t", name, "Enter"]).ok);
  await until("approvals");
  const board = await (await fetch(base + "sessions/active?detail=1&screens=1")).json();
  assert.equal(board.sessions[0].attention, "approval");
  assert.match(board.screens[id], /PRIVATE/);
  assert.ok(tmux.tmux(["kill-session", "-t", name]).ok);
  await until("sessions", "approvals");
  writeFileSync(join(home, "rate-limits-claude-test.json"), "{}");
  await until("quota");
  const head = randomUUID();
  conductor.watch(head, {
    sessionId: id, title: "PRIVATE", cwd: home, agent: "claude", taskId: null, commands: {},
    accept: { doneWhen: ["PRIVATE"], check: [], evidence: ["notes.md"], review: false },
  });
  await until("conductor");
  assert.equal((await (await fetch(base + "conductor")).json()).boards[0].head, head);
  const plan = await fetch(base + "plans/" + head, { method: "PUT", body: JSON.stringify({
    title: "PRIVATE", updatedAt: new Date().toISOString(), note: "", decisions: [], waves: [],
  }) });
  assert.ok(plan.ok, await plan.text());
  await until("plans");
  const post = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "POST", body: JSON.stringify(body) });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  writeFileSync(join(home, "claude"), `#!${process.execPath}
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      if (JSON.parse(line).type === "user") console.log(JSON.stringify({
        type:"control_request", request_id:"test", request:{subtype:"can_use_tool", tool_name:"Bash", input:{command:"PRIVATE"}}
      }));
    });
  `, { mode: 0o755 });
  const chat = await post("chat/sessions", { agent:"claude", cwd:home, openedBy:{agent:"test"}, title:"PRIVATE" });
  await until("chats");
  await post("chat/sessions/" + chat.sessionId + "/messages", { text:"PRIVATE" });
  await until("chats", "approvals");
  await post("chat/sessions/" + chat.sessionId + "/permission", { reqId:"test", allow:false });
  await until("approvals");
  const closed = await fetch(base + "chat/sessions/" + chat.sessionId, { method:"DELETE" });
  assert.ok(closed.ok);
  await until("chats");
  await reader.cancel();
});
