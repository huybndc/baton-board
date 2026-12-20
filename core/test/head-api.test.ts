import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-head-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy.json");
process.env.BATON_TMUX_SOCKET = `baton-head-${process.pid}`;
const { createServer } = await import("../src/server.ts");
after(() => {
  try { execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" }); } catch {}
  rmSync(tmp, { recursive: true, force: true });
});
test("head: provenance, chat/terminal children, plan acceptance, mailbox and signing guards", async () => {
  mkdirSync(path.join(tmp, "bin"));
  writeFileSync(path.join(tmp, "bin", "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  process.env.PATH = `${tmp}/bin:${process.env.PATH}`;
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const api = async (method: string, url: string, body?: object, board = false) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(board ? { origin: base } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() as any };
  };
  const created: [string, string][] = [];
  const open = async (kind: string, extra: object) => {
    const r = await api("POST", kind, { agent: "antigravity", cwd: tmp, openedBy: { agent: "Claude", sessionId: "desktop" }, ...extra });
    if (r.json.sessionId) created.push([kind, r.json.sessionId]);
    return r;
  };
  const accept = { doneWhen: ["Có kết quả"], evidence: ["result.txt"] };
  try {
    assert.equal((await api("POST", "/api/sessions", { agent: "antigravity", cwd: tmp, role: "head" })).status, 400);
    const parent = await open("/api/sessions", { role: "head" });
    const head = parent.json.sessionId;
    const independent = await open("/api/sessions", { role: "head", openedBy: { agent: "Claude", sessionId: head } });
    assert.equal(independent.status, 200);
    assert.equal(independent.json.level, 1, "a head opened inside Baton is independent and needs no acceptance");
    const chat = await open("/api/chat/sessions", { role: "head", openedBy: { agent: "Claude", sessionId: head } });
    assert.equal(chat.status, 200);
    assert.equal(chat.json.level, 1);
    const cid = chat.json.sessionId;
    const row = (await api("GET", `/api/chat/sessions/${cid}`)).json;
    assert.equal(row.role, "head");
    assert.equal(row.openedBy.sessionId, head);
    // Terminal and dialog children of a dialog head both need acceptance.
    for (const kind of ["/api/sessions", "/api/chat/sessions"]) {
      const bare = await open(kind, { openedBy: { agent: "head", sessionId: cid } });
      assert.equal(bare.status, 409, kind);
    }
    const plan = { title: "Alpha", updatedAt: new Date().toISOString(), note: "", decisions: [], waves: [{ name: "1", tasks: [{ id: "t1", title: "task", role: "", sessionId: null, waitsFor: [], done: false, accept }] }] };
    assert.equal((await api("PUT", `/api/plans/${cid}`, plan)).status, 200);
    const child = await open("/api/sessions", { openedBy: { agent: "head", sessionId: cid }, taskId: "t1" });
    assert.equal(child.status, 200);
    assert.equal(child.json.level, 2);
    const reply = `/api/terminal/${child.json.sessionId}/reply`;
    const { saveUpload } = await import("../src/uploads.ts");
    const image = saveUpload(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const attach = { text: "", images: [image.name], messageOnly: true };
    assert.equal((await api("POST", reply, attach)).status, 403);
    assert.equal((await api("POST", reply, attach, true)).status, 200, "terminal child accepts an image alone");
    assert.equal((await api("POST", reply, { ...attach, text: "ảnh", images: ["unknown.png"] }, true)).status, 400);
    const board = (await api("GET", "/api/conductor")).json.boards.find((b: any) => b.head === cid);
    assert.equal(board.items[child.json.sessionId].taskId, "t1");
    assert.equal((await api("POST", `/api/mailbox/${cid}/reply`, { text: "Tin từ đầu não" })).status, 200);
    assert.equal((await api("GET", `/api/mailbox/${cid}`)).json.messages[0].text, "Tin từ đầu não");
    // Only Huy changes an existing signature; role cannot be supplied through sign.
    const sign = (id: string, sessionId: string, huy = false) => api("POST", "/api/sessions/sign", { ids: [id], openedBy: { agent: "Claude", sessionId } }, huy);
    assert.equal((await sign(head, "other")).status, 409);
    assert.equal((await sign(cid, child.json.sessionId, true)).status, 409, "cycles across chat and terminal rejected");
    assert.equal((await sign(head, "renamed", true)).status, 200);
    assert.equal((await api("GET", "/api/sessions/active?detail=1")).json.sessions.find((r: any) => r.id === head).role, "head");
    const grandchild = await open("/api/chat/sessions", { openedBy: { agent: "child", sessionId: child.json.sessionId }, accept });
    assert.equal(grandchild.json.level, 3);
    const tooDeep = await open("/api/sessions", { openedBy: { agent: "grandchild", sessionId: grandchild.json.sessionId }, accept });
    assert.equal(tooDeep.status, 409);
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [head], openedBy: { agent: "x" } }, false)).status, 409);
    assert.equal((await api("POST", `/api/mailbox/${cid}/send`, { text: "Tin tới hộp thoại", terminal: true }, true)).status, 200);
    const messages = (await api("GET", `/api/mailbox/${cid}`)).json.messages;
    assert.ok(messages.at(-1).deliveredAt, "mail reaches the chat head directly");
  } finally {
    for (const [kind, id] of created.reverse()) await api("DELETE", `${kind}/${id}`);
    server.close();
  }
});
