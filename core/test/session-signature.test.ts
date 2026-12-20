import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-signature-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-signature-test-${process.pid}`;

const { createServer } = await import("../src/server.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("a session keeps the signature of whoever opened it", async () => {
  const fakeBin = path.join(tmp, "bin");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(path.join(fakeBin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  const savedPath = process.env.PATH ?? "";
  process.env.PATH = `${fakeBin}:${savedPath}`;
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`http://${host}${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const created: string[] = [];
  const open = async (extra: Record<string, unknown>, headers?: Record<string, string>) => {
    const r = await api("POST", "/api/sessions", { agent: "antigravity", cwd: tmp, ...extra }, headers);
    if (r.json.sessionId) created.push(r.json.sessionId);
    return r;
  };
  const signatureOf = async (id: string) => (await api("GET", "/api/sessions/active")).json.sessions.find((s: any) => s.id === id).openedBy;
  try {
    const signed = await open({ openedBy: { agent: " Claude Code ", sessionId: "f4dae703", note: "gộp   gamma_old" } });
    assert.equal(signed.status, 200);
    assert.deepEqual(await signatureOf(signed.json.sessionId), { agent: "Claude Code", sessionId: "f4dae703", note: "gộp gamma_old" });

    for (const missing of [{}, { openedBy: null }]) {
      const refused = await open(missing);
      assert.equal(refused.status, 400, "a tool or agent must sign");
      assert.match(refused.json.error, /openedBy/);
    }
    const chatRefused = await api("POST", "/api/chat/sessions", { cwd: tmp });
    assert.equal(chatRefused.status, 400, "a chat must be signed too");
    assert.match(chatRefused.json.error, /openedBy/);
    const chat = await api("POST", "/api/chat/sessions", { cwd: tmp, openedBy: { agent: "Codex", sessionId: "c0dex" } });
    assert.equal(chat.status, 200);
    const chatRow = (await api("GET", "/api/chat/sessions")).json.sessions.find((s: any) => s.id === chat.json.sessionId);
    assert.deepEqual(chatRow.openedBy, { agent: "Codex", sessionId: "c0dex" });

    // a session from before signatures were required: its record has none
    const old = async () => {
      const r = await open({ openedBy: { agent: "x" } });
      const file = path.join(tmp, "baton-core-sessions.json");
      const all = JSON.parse(readFileSync(file, "utf8"));
      all[r.json.sessionId].openedBy = null;
      writeFileSync(file, JSON.stringify(all));
      return r.json.sessionId as string;
    };
    const rowOf = async (id: string) => (await api("GET", "/api/sessions/active")).json.sessions.find((s: any) => s.id === id);
    const board = { origin: `http://${host}`, "sec-fetch-site": "same-origin" };
    const a = await old();
    const b = await old();
    const head = { agent: "Claude Code", sessionId: "11111111-1111-4111-8111-111111111111", name: " Alpha -  điều phối " };
    // a head outside Baton claims what it opened
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [a, b], openedBy: head })).status, 200);
    assert.deepEqual((await rowOf(a)).openedBy, { agent: "Claude Code", sessionId: head.sessionId, name: "Alpha - điều phối" });
    assert.equal((await rowOf(b)).level, 2);
    // an agent may not take over a signed session, and a refused call changes nothing
    const c = await old();
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [c, a], openedBy: { agent: "Other" } })).status, 409);
    assert.equal((await rowOf(c)).openedBy, null);
    // Huy on the board may rename
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [a], openedBy: { ...head, name: "Tên Huy đặt" } }, board)).status, 200);
    assert.equal((await rowOf(a)).openedBy.name, "Tên Huy đặt");
    // children move down with their parent
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [c], openedBy: { agent: "lead", sessionId: a } })).status, 200);
    assert.equal((await rowOf(c)).level, 3);
    // no loops, no level 4, no unknown ids, no empty or bad requests
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [a], openedBy: { agent: "x", sessionId: c } }, board)).status, 409);
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [a], openedBy: { agent: "x", sessionId: a } }, board)).status, 409);
    const d = await old();
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [d], openedBy: { agent: "x", sessionId: c } })).status, 409);
    assert.equal((await api("POST", "/api/sessions/sign", { ids: ["22222222-2222-4222-8222-222222222222"], openedBy: head })).status, 404);
    for (const bad of [{ ids: [], openedBy: head }, { ids: "x", openedBy: head }, { ids: [d] }, { ids: [d], openedBy: { agent: " " } }]) {
      assert.equal((await api("POST", "/api/sessions/sign", bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [d], openedBy: head }, { origin: "https://evil.com" })).status, 403);
    assert.equal((await api("POST", "/api/sessions/sign", { ids: [chat.json.sessionId], openedBy: head }, board)).status, 200);
    await api("DELETE", `/api/chat/sessions/${chat.json.sessionId}`);

    const fromWeb = await open({}, { origin: `http://${host}`, "sec-fetch-site": "same-origin" });
    assert.deepEqual(await signatureOf(fromWeb.json.sessionId), { agent: "Huy" });


    await api("PATCH", `/api/sessions/${signed.json.sessionId}`, { title: "đổi tên" });
    assert.equal((await signatureOf(signed.json.sessionId)).agent, "Claude Code");

    for (const bad of ["claude", {}, { agent: "  " }, { agent: 5 }, { agent: "x", sessionId: 7 }, { agent: "x", note: [] }]) {
      assert.equal((await open({ openedBy: bad })).status, 400, JSON.stringify(bad));
    }
  } finally {
    for (const id of created) await api("DELETE", `/api/sessions/${id}`);
    server.close();
    process.env.PATH = savedPath;
  }
});
