import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-level-"));
process.env.BATON_HOME = tmp;
process.env.BATON_AGY_SETTINGS = path.join(tmp, "agy-settings.json");
process.env.BATON_TMUX_SOCKET = `baton-level-test-${process.pid}`;

const { createServer } = await import("../src/server.ts");

after(() => {
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("API chặn phiên cấp 4 và ghi cấp vào danh sách", async () => {
  const fakeBin = path.join(tmp, "bin");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(path.join(fakeBin, "agy"), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
  process.env.PATH = `${fakeBin}:${process.env.PATH ?? ""}`;
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  const open = async (openedBy?: unknown, extra: object = {}) => {
    const r = await fetch(`http://${host}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...extra, agent: "antigravity", cwd: tmp, openedBy: openedBy ?? { agent: "test" }, accept: { doneWhen: ["mở được"], evidence: ["log.txt"] } }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  let brain: any, lead: any, worker: any;
  try {
    brain = await open({ agent: "Claude desktop", sessionId: "outside" }, { role: "head" });
    assert.equal(brain.json.level, 1);
    const row = (await (await fetch(`http://${host}/api/sessions/active?detail=1`)).json() as any).sessions.find((s: any) => s.id === brain.json.sessionId);
    assert.equal(row.role, "head");
    assert.deepEqual(row.openedBy, { agent: "Claude desktop", sessionId: "outside" });
    lead = await open({ agent: "Copilot", sessionId: brain.json.sessionId });
    assert.equal(lead.json.level, 2);
    worker = await open({ agent: "Claude", sessionId: lead.json.sessionId });
    assert.equal(worker.json.level, 3);
    const tooDeep = await open({ agent: "agy", sessionId: worker.json.sessionId });
    assert.equal(tooDeep.status, 409);
    assert.match(tooDeep.json.error, /tối đa 3 cấp/);
    const list = (await (await fetch(`http://${host}/api/sessions/active`)).json()) as any;
    const rows: any[] = list.sessions;
    assert.equal(rows.find((s) => s.id === worker.json.sessionId)?.level, 3);
  } finally {
    for (const r of [brain, lead, worker]) if (r?.json.sessionId) await fetch(`http://${host}/api/sessions/${r.json.sessionId}`, { method: "DELETE" });
    server.close();
  }
});
