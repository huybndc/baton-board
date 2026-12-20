import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildSessionHandoff } from "../src/sessions.ts";

function makeTempRepo(): { dir: string; baseSha: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-handoff-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  writeFileSync(path.join(dir, "app.ts"), "export const a = 1;\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, baseSha };
}

describe("session handoff (Step 2 Carry)", () => {
  it("includes branch, diffStat (+add -del), and commits since worktree base in 0-token brief", () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-carry-"));
    const { dir, baseSha } = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      execFileSync("git", ["checkout", "-b", "agent/feat-carry"], { cwd: dir, stdio: "ignore" });
      writeFileSync(path.join(dir, "step1.ts"), "export const s = 1;\n");
      execFileSync("git", ["add", "step1.ts"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "feat: add step1"], { cwd: dir, stdio: "ignore" });
      // Uncommitted edit + untracked file
      writeFileSync(path.join(dir, "app.ts"), "export const a = 2;\nexport const b = 3;\n");
      writeFileSync(path.join(dir, "notes.md"), "todo 1\ntodo 2\n");

      const sid = "44444444-4444-4444-8444-444444444444";
      writeFileSync(
        path.join(batonHome, "baton-core-sessions.json"),
        JSON.stringify({
          [sid]: {
            id: sid,
            agent: "codex",
            cwd: dir,
            worktree: { path: dir, branch: "agent/feat-carry", base: baseSha },
            prompt: "Hoàn thiện Carry worker",
            title: "Baton - Carry worker",
            createdAt_ms: Date.now(),
          },
        }),
      );

      const h = buildSessionHandoff(sid);
      assert.ok(h);
      assert.equal(h.branch, "agent/feat-carry");
      assert.match(h.diffStat, /M app\.ts \(\+2 -1\)/);
      assert.match(h.diffStat, /\? notes\.md \(\+2 -0\)/);
      assert.equal(h.recentCommits.length, 1);
      assert.match(h.recentCommits[0], /feat: add step1/);
      assert.match(h.prompt, /Nhánh git: agent\/feat-carry/);
      assert.match(h.prompt, /Thay đổi chưa commit \(2 file, \+4 -1\)/);
      assert.match(h.prompt, /Commit gần nhất trên nhánh/);
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles chat:<uuid> sessions via HTTP /api/session/:id/handoff and rejects malformed URI with 400", async () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-chat-carry-"));
    const { dir } = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      writeFileSync(path.join(dir, "app.ts"), "export const a = 99;\n");
      const chatId = "55555555-5555-4555-8555-555555555555";
      mkdirSync(path.join(batonHome, "chat"), { recursive: true });
      writeFileSync(
        path.join(batonHome, "chat", `${chatId}.meta.json`),
        JSON.stringify({ id: chatId, agent: "claude", account: "capped-2", cwd: dir, title: "Baton - Chat carry", createdAt: Date.now() }),
      );
      writeFileSync(
        path.join(batonHome, "chat", `${chatId}.jsonl`),
        [
          JSON.stringify({ t: "user", text: "Sửa app.ts sang 99", seq: 1, at: Date.now() }),
          JSON.stringify({ t: "text", text: "Đã đổi a = 99, còn thiếu test.", seq: 2, at: Date.now() }),
        ].join("\n") + "\n",
      );

      const { createServer } = await import("../src/server.ts");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      try {
        const res = await fetch(`${base}/api/session/chat:${chatId}/handoff`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          sessionId: string;
          agent: string;
          accountId: string;
          branch: string;
          lastUser: string;
          lastAssistant: string;
          diffStat: string;
          prompt: string;
        };
        assert.equal(body.sessionId, chatId);
        assert.equal(body.agent, "claude");
        assert.equal(body.accountId, "capped-2");
        assert.equal(body.branch, "main");
        assert.equal(body.lastUser, "Sửa app.ts sang 99");
        assert.equal(body.lastAssistant, "Đã đổi a = 99, còn thiếu test.");
        assert.match(body.diffStat, /M app\.ts \(\+1 -1\)/);
        assert.match(body.prompt, /Đã đổi a = 99/);

        const rBad = await fetch(`${base}/api/session/%E0%A4%A/handoff`);
        assert.equal(rBad.status, 400);

        const r404 = await fetch(`${base}/api/session/66666666-6666-4666-8666-666666666666/handoff`);
        assert.equal(r404.status, 404);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
