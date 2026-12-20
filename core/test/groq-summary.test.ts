import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { auditSafety, clearSummaryCache, summarizeSessionChanges } from "../src/groqSummary.ts";

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-groq-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  writeFileSync(path.join(dir, "app.ts"), "export const a = 1;\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("groqSummary", () => {
  it("returns clean without calling Groq when repo has no changes", async () => {
    const dir = makeTempRepo();
    let calls = 0;
    try {
      const res = await summarizeSessionChanges(dir, "s-clean", {
        keys: [{ key: "k1", provider: "groq" }],
        fetchImpl: (async () => {
          calls++;
          throw new Error("should not call fetch");
        }) as unknown as typeof fetch,
      });
      assert.equal(res.source, "clean");
      assert.equal(calls, 0);
      assert.equal(res.safety.ok, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("calls Groq with primary->backup failover on 429, caches by diff hash, and honors refresh=1", async () => {
    clearSummaryCache();
    const dir = makeTempRepo();
    let calls = 0;
    const authHeaders: string[] = [];
    try {
      writeFileSync(path.join(dir, "app.ts"), "export const a = 2;\nexport const b = 3;\n");

      const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
        calls++;
        const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        authHeaders.push(auth);
        if (auth === "Bearer key-primary") {
          return new Response("rate limit", { status: 429 });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    headline: "Cập nhật giá trị cấu hình chính trong ứng dụng.",
                    bullets: ["Đổi tham số xử lý sang mức mới.", "Bổ sung thêm biến hỗ trợ."],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch;

      const keys = [
        { key: "key-primary", provider: "groq" as const },
        { key: "key-backup", provider: "groq-backup" as const },
      ];

      const r1 = await summarizeSessionChanges(dir, "s-1", { keys, fetchImpl: fakeFetch });
      assert.equal(r1.source, "groq");
      assert.equal(r1.provider, "groq-backup");
      assert.equal(r1.cached, false);
      assert.equal(calls, 2);
      assert.deepEqual(authHeaders, ["Bearer key-primary", "Bearer key-backup"]);
      assert.match(r1.headline, /Cập nhật/);
      assert.equal(r1.bullets.length, 2);

      // Second call hits cache -> 0 new fetches
      const r2 = await summarizeSessionChanges(dir, "s-1", { keys, fetchImpl: fakeFetch });
      assert.equal(r2.cached, true);
      assert.equal(calls, 2);

      // refresh=true bypasses cache
      const r3 = await summarizeSessionChanges(dir, "s-1", { keys, fetchImpl: fakeFetch, refresh: true });
      assert.equal(r3.cached, false);
      assert.equal(calls, 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back cleanly to 0-token summary when no Groq key is configured", async () => {
    clearSummaryCache();
    const dir = makeTempRepo();
    try {
      writeFileSync(path.join(dir, "app.ts"), "export const a = 5;\n");
      const res = await summarizeSessionChanges(dir, "s-fb", { keys: [] });
      assert.equal(res.source, "fallback");
      assert.equal(res.provider, null);
      assert.ok(res.headline.length > 0);
      assert.ok(res.bullets.length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags sensitive files deterministically regardless of LLM", () => {
    const safe = auditSafety([
      { path: "core/src/changes.ts", status: "added", staged: false, untracked: true, additions: 10, deletions: 0, binary: false },
    ]);
    assert.equal(safe.ok, true);

    const risky = auditSafety([
      { path: "core/src/policy.ts", status: "modified", staged: false, untracked: false, additions: 2, deletions: 1, binary: false },
      { path: "core/test/old.test.ts", status: "deleted", staged: false, untracked: false, additions: 0, deletions: 50, binary: false },
    ]);
    assert.equal(risky.ok, false);
    assert.equal(risky.flags.length, 2);
  });

  it("serves GET /api/session/:id/changes/summary via HTTP", async () => {
    clearSummaryCache();
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-groq-"));
    const dir = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    const prevKey = process.env.GROQ_API_KEY;
    const prevBackup = process.env.GROQ_API_KEY_BACKUP;
    process.env.BATON_HOME = batonHome;
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY_BACKUP;
    try {
      writeFileSync(path.join(dir, "app.ts"), "export const a = 42;\n");
      const sid = "77777777-7777-4777-8777-777777777777";
      writeFileSync(
        path.join(batonHome, "baton-core-sessions.json"),
        JSON.stringify({ [sid]: { id: sid, agent: "codex", cwd: dir, prompt: "test", createdAt_ms: Date.now() } }),
      );
      const { createServer } = await import("../src/server.ts");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const { port } = server.address() as AddressInfo;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/session/${sid}/changes/summary`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { source: string; headline: string; safety: { ok: boolean } };
        assert.equal(body.source, "fallback");
        assert.ok(body.headline.includes("1 file"));
        assert.equal(body.safety.ok, true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
      if (prevBackup !== undefined) process.env.GROQ_API_KEY_BACKUP = prevBackup;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
