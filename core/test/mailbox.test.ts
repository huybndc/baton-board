import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Server } from "node:http";

const home = mkdtempSync(path.join(os.tmpdir(), "baton-mail-test-"));
process.env.BATON_HOME = home;
process.env.BATON_TMUX_SOCKET = `baton-mail-test-${process.pid}`;
const { createServer } = await import("../src/server.ts");
let server: Server;
let url: string;
async function start() {
  server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const stop = () => new Promise<void>((done) => server.close(() => done()));
before(start);
after(async () => { await stop(); rmSync(home, { recursive: true, force: true }); });
const id = "claude-desktop-A";
function post(op: string, body: object, origin?: string, head = id) {
  return fetch(`${url}/api/mailbox/${head}/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
}
const read = async () => (await fetch(`${url}/api/mailbox/${id}`)).json();
test("browser mail survives restart, is claimed once across hook/listen, and only acknowledged after output", async () => {
  assert.equal((await post("send", { text: "chào" })).status, 403);
  assert.equal((await post("send", { text: "chào" }, "https://elsewhere.example")).status, 403);
  const response = await post("send", { text: "chào" }, url);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.head, id);
  const box = await read();
  assert.deepEqual(saved.message, box.messages[0]);
  assert.equal(box.previewAt, saved.message.at);
  assert.equal((await read()).messages[0].deliveredAt, null);
  await stop();
  await start();
  const other = await (await post("receive", { via: "hook" }, undefined, "other-head")).json();
  assert.deepEqual(other.messages, []);
  const [first, second] = await Promise.all(["listen", "hook"].map(async via => (await post("receive", { via })).json()));
  const batch = [first, second].find(r => r.messages.length);
  assert.equal(first.messages.length + second.messages.length, 1);
  assert.equal(batch.messages[0].text, "chào");
  assert.equal((await read()).messages[0].deliveredAt, null);
  assert.equal((await post("ack", { receipt: batch.receipt })).status, 200);
  assert.ok((await read()).messages[0].deliveredAt);
  await post("reply", { text: "đã nhận", author: "huy" });
  assert.deepEqual((await read()).messages.map((m: { author: string }) => m.author), ["huy", "head"]);
  await post("receive", { via: "listen" });
  assert.equal((await read()).presence, "listen");
});

test("a stopped consumer releases its claim, presence expires, and a different head cannot acknowledge it", async () => {
  const { Mailbox } = await import("../src/mailbox.ts");
  const store = new Mailbox();
  try {
    store.append("lease", "huy", "giữ lại");
    const first = store.receive("lease", "listen", 1000);
    store.ack("other", first.receipt!);
    assert.equal(store.receive("lease", "hook", 2000).messages.length, 0);
    assert.equal(store.summary("lease", 3000).presence, "hook");
    const retry = store.receive("lease", "listen", 11_001);
    assert.equal(retry.messages[0].text, "giữ lại");
    store.ack("lease", first.receipt!);
    assert.equal(store.summary("lease").pending, 1);
    store.ack("lease", retry.receipt!);
    assert.equal(store.summary("lease", 80_000).presence, "offline");
    assert.equal(store.summary("lease").pending, 0);
  } finally { store.close(); }
});

test("mailbox sends only verified upload IDs, including image-only messages", async () => {
  const {saveUpload} = await import("../src/uploads.ts");
  const {name,path} = saveUpload(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  const target = "fixture-image";
  assert.equal((await post("send",{text:"",images:[name]},undefined,target)).status,403);
  assert.equal((await post("send",{text:"",images:["unknown.png"]},url,target)).status,400);
  assert.equal((await post("send",{text:"",images:[name]},url,target)).status,200);
  const batch = await (await post("receive",{via:"listen"},undefined,target)).json();
  assert.equal(batch.messages.length,1);
  assert.ok(batch.messages[0].text.endsWith("[ảnh] "+path));
});
