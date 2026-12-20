import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("only the board can create the shared scratch directory on demand", async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), "baton-quick-"));
  process.env.HOME = process.env.BATON_HOME = home;
  process.env.BATON_TMUX_SOCKET = "baton-quick-" + process.pid;
  process.env.BATON_LOGIN_CHECKS = "off";
  const { createServer, newConductor } = await import("../src/server.ts");
  const server = createServer({ conductor: newConductor() }).listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const cwd = path.join(home, "projects", "_scratch");
  const open = (dir: string, board = true) => fetch(base + "/api/chat/sessions", {
    method: "POST", headers: { "content-type": "application/json", ...(board ? { origin: base } : {}) },
    body: JSON.stringify({ cwd: dir, agent: "claude", ...(!board && { openedBy: { agent: "test", sessionId: "worker" } }) }),
  });
  assert.equal((await open(cwd, false)).status, 400);
  assert.equal((await open(cwd + "-other")).status, 400);
  assert.equal(existsSync(cwd + "-other"), false);
  assert.equal(existsSync(cwd), false);
  for (let i = 0; i < 2; i++) {
    const response = await open(cwd);
    assert.equal(response.status, 200);
    assert.ok(statSync(cwd).isDirectory());
    const { sessionId } = await response.json() as { sessionId: string };
    const url = base + "/api/chat/sessions/" + sessionId;
    assert.equal(((await (await fetch(url)).json()) as {cwd: string}).cwd, cwd);
    await fetch(url, { method: "DELETE" });
  }
});
