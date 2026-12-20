import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const cwd = mkdtempSync(path.join(os.tmpdir(), "baton-review-"));
process.env.BATON_HOME = cwd;
process.env.BATON_AGY_SETTINGS = path.join(cwd, "agy.json");
process.env.BATON_TMUX_SOCKET = `baton-review-${process.pid}`;
for (const bin of ["codex", "agy", "claude", "copilot"]) {
  writeFileSync(path.join(cwd, bin), "#!/bin/sh\nexec cat\n", { mode: 0o755 });
}
process.env.PATH = `${cwd}:${process.env.PATH}`;
const { createServer, newConductor } = await import("../src/server.ts");
const { readMeta, writeMeta } = await import("../src/sessions.ts");
const { readChatMeta } = await import("../src/chatRoutes.ts");
const { writeReading } = await import("../src/quota.ts");
const worker = randomUUID();
writeMeta({ [worker]: { agent: "codex", cwd, createdAt_ms: Date.now(), prompt: "" } });
writeReading("codex", { fiveHour: { usedPercentage: 1, resetsAt_sec: Date.now() / 1000 + 3600 }, sevenDay: null }, Date.now());
writeFileSync(path.join(cwd, "baton-policy.json"), JSON.stringify({
  roleOrder: { review: ["codex", "claude", "antigravity"] },
  agents: { claude: { manualPercent: 10 }, antigravity: { manualPercent: 10 } },
}));
const conductor = newConductor();
const server = createServer({ conductor }).listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const created: string[] = [];
after(async () => {
  for (const url of created) await fetch(url, { method: "DELETE" });
  server.close();
  rmSync(cwd, { recursive: true, force: true });
});

const chat = "/api/chat/sessions";
const terminal = "/api/sessions";
async function open(route: string, fields: object, sessionId: string = worker) {
  const r = await fetch(base + route, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd, openedBy: { agent: "tool", sessionId }, accept: { doneWhen: ["Có kết quả"], evidence: ["result.txt"] }, ...fields }) });
  const body = await r.json() as { sessionId: string; error: string };
  if (body.sessionId) created.push(base + route + "/" + body.sessionId);
  return { status: r.status, ...body };
}

for (const route of [terminal, chat]) {
  test(`${route} refuses a Codex review by role or review title`, async () => {
    for (const fields of [
      { title: "Baton - Kiểm chéo" },
      { title: "Baton - Kiểm chéo".normalize("NFD") },
      { title: "Gamma - Kiểm hoá đơn" },
      { title: "Baton - Review mã" },
      { title: "Baton - Nghiệm thu" },
      { title: "  Kiểm  " },
      { role: "review" },
      { role: "worker", title: "kiểm chéo" },
    ]) {
      const r = await open(route, { agent: "codex", ...fields });
      assert.equal(r.status, 409, JSON.stringify(r));
      assert.match(r.error, /Codex.*chọn.*claude/i);
      assert.equal(r.sessionId, undefined);
    }
  });

  test(`${route} allows Codex when title is ordinary even if prompt mentions review`, async () => {
    for (const fields of [
      { title: "Máy Linux - Tự đồng bộ quy tắc", prompt: "Kiểm chéo: mở phiên kiểm qua Baton" },
      { title: "Baton - Sửa lỗi rào kiểm", prompt: "Hãy review mã" },
      { title: "Baton\t-\tKiểm", prompt: "" },
    ]) {
      const r = await open(route, { agent: "codex", run: false, ...fields });
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.ok(r.sessionId);
      const meta = route === chat ? readChatMeta(r.sessionId) : readMeta()[r.sessionId];
      assert.equal(meta?.agent, "codex");
      assert.equal(meta?.role, undefined);
    }
  });

  test(`${route} uses the stored parent's agent, saves the review role and records the actual reviewer`, async () => {
    const parent = await open(chat, { agent: "claude", title: "Preview" });
    assert.equal(parent.status, 200);
    assert.equal(readChatMeta(parent.sessionId)?.role, undefined);
    const same = await open(route, { agent: "claude", role: "review" }, parent.sessionId);
    assert.equal(same.status, 409);
    assert.match(same.error, /claude.*chọn.*antigravity/i);
    for (const agent of ["auto", undefined, "", "antigravity"]) {
      const r = await open(route, { agent, title: "Baton - Nghiệm thu" }, parent.sessionId);
      assert.equal(r.status, 200, JSON.stringify(r));
      const meta = route === chat ? readChatMeta(r.sessionId) : readMeta()[r.sessionId];
      const item = conductor.list().find(board => board.head === parent.sessionId)!.items[r.sessionId];
      for (const record of [meta, item]) {
        assert.equal(record?.agent, "antigravity");
        assert.equal(record?.role, "review");
      }
    }
  });
}

test("no eligible quota returns 409 without falling back to Codex or the parent", async () => {
  const parent = randomUUID();
  writeMeta({ ...readMeta(), [parent]: { agent: "claude", cwd, createdAt_ms: Date.now(), prompt: "" } });
  writeFileSync(path.join(cwd, "baton-policy.json"), JSON.stringify({
    agents: { copilot: { standby: true }, antigravity: { standby: true } },
  }));
  for (const route of [terminal, chat]) {
    const r = await open(route, { agent: "auto", title: "Kiểm" }, parent);
    assert.equal(r.status, 409);
    assert.match(r.error, /hạn mức/);
    assert.equal(r.sessionId, undefined);
  }
});
