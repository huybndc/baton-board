import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  captureTimelinePoint,
  getTimelinePoint,
  listTimelinePoints,
  observeSessionState,
  resetTimelineObserver,
  summarizeTimelinePoint,
} from "../src/timeline.ts";
import { clearSummaryCache, summarizeSessionChanges } from "../src/groqSummary.ts";

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-timeline-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  writeFileSync(path.join(dir, "app.ts"), "export const v = 0;\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("timeline (Step 3A — 0-token checkpoints)", () => {
  it("captures checkpoints on working->waiting transition, deduplicates unchanged diff, and leaves git history untouched", () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-tl-"));
    const dir = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    resetTimelineObserver();
    try {
      const sid = "88888888-8888-4888-8888-888888888888";
      const commitsBefore = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();

      // Idle -> idle does not record
      assert.equal(observeSessionState(sid, "idle", dir, "init"), false);
      // Working -> does not record yet
      assert.equal(observeSessionState(sid, "working", dir, "editing"), false);
      // Edit file, then working -> waiting records checkpoint #1
      writeFileSync(path.join(dir, "app.ts"), "export const v = 1;\n");
      assert.equal(observeSessionState(sid, "waiting", dir, "Đổi v = 1"), true);

      // Working -> idle with NO new edit deduplicates
      assert.equal(observeSessionState(sid, "working", dir, "check"), false);
      assert.equal(observeSessionState(sid, "idle", dir, "still v = 1"), false);

      // New edit -> working -> idle records checkpoint #2
      writeFileSync(path.join(dir, "app.ts"), "export const v = 2;\nexport const w = 3;\n");
      assert.equal(observeSessionState(sid, "working", dir, "editing 2"), false);
      assert.equal(observeSessionState(sid, "idle", dir, "Đổi v = 2"), true);

      const list = listTimelinePoints(sid);
      assert.equal(list.length, 2);
      // Newest first
      assert.equal(list[0].label, "Đổi v = 2");
      assert.equal(list[1].label, "Đổi v = 1");

      const detail = getTimelinePoint(sid, list[0].pointId);
      assert.ok(detail);
      assert.match(detail.diffs["app.ts"].diff, /\+export const v = 2;/);

      // Zero commits added to git repo
      const commitsAfter = execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
      assert.equal(commitsAfter, commitsBefore);
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps ring buffer at 20 points per session and skips non-git directories", () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-tl2-"));
    const dir = makeTempRepo();
    const noGit = mkdtempSync(path.join(os.tmpdir(), "baton-nogit-tl-"));
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      const sid = "99999999-9999-4999-8999-999999999999";
      const nonRepo = captureTimelinePoint(noGit, sid, { trigger: "manual" });
      assert.equal(nonRepo.created, false);
      assert.equal(nonRepo.reason, "not-a-repo");

      for (let i = 1; i <= 25; i++) {
        writeFileSync(path.join(dir, "app.ts"), `export const v = ${i};\n`);
        const r = captureTimelinePoint(dir, sid, { trigger: "turn", label: `Lượt ${i}` });
        assert.equal(r.created, true);
      }
      const list = listTimelinePoints(sid);
      assert.equal(list.length, 20);
      assert.equal(list[0].label, "Lượt 25");
      assert.equal(list[19].label, "Lượt 6");
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
      rmSync(noGit, { recursive: true, force: true });
    }
  });

  it("serves GET/POST /api/session/:id/timeline and /:pointId for terminal and chat:<uuid> sessions", async () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-tl-http-"));
    const dir = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      writeFileSync(path.join(dir, "app.ts"), "export const v = 42;\n");
      const chatId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      mkdirSync(path.join(batonHome, "chat"), { recursive: true });
      writeFileSync(
        path.join(batonHome, "chat", `${chatId}.meta.json`),
        JSON.stringify({ id: chatId, agent: "claude", cwd: dir, title: "Chat TL", createdAt: Date.now() }),
      );

      const { createServer } = await import("../src/server.ts");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      try {
        // Manual capture via POST
        const post = await fetch(`${base}/api/session/chat:${chatId}/timeline`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: "Chốt mốc đầu" }),
        });
        assert.equal(post.status, 200);
        const postBody = (await post.json()) as { created: boolean; point: { pointId: string; label: string } };
        assert.equal(postBody.created, true);
        assert.equal(postBody.point.label, "Chốt mốc đầu");

        // List points via GET
        const listRes = await fetch(`${base}/api/session/chat:${chatId}/timeline`);
        assert.equal(listRes.status, 200);
        const listBody = (await listRes.json()) as { points: { pointId: string; diffs?: unknown }[] };
        assert.equal(listBody.points.length, 1);
        assert.equal(listBody.points[0].diffs, undefined);

        // Fetch point detail
        const detailRes = await fetch(`${base}/api/session/chat:${chatId}/timeline/${postBody.point.pointId}`);
        assert.equal(detailRes.status, 200);
        const detailBody = (await detailRes.json()) as { point: { diffs: Record<string, { diff: string }> } };
        assert.match(detailBody.point.diffs["app.ts"].diff, /\+export const v = 42;/);

        // Bad URI returns 400; missing point returns 404
        assert.equal((await fetch(`${base}/api/session/%E0%A4%A/timeline`)).status, 400);
        assert.equal((await fetch(`${base}/api/session/chat:${chatId}/timeline/pt-missing`)).status, 404);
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

  it("Method A: reuses cached Groq summary at capture time (0 extra calls) and persists on-demand point summary", async () => {
    clearSummaryCache();
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-tl-groq-"));
    const dir = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      const sid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      writeFileSync(path.join(dir, "app.ts"), "export const v = 100;\n");

      let calls = 0;
      const fakeFetch = (async () => {
        calls++;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    headline: `Đổi cấu hình phiên sang mức ${calls}.`,
                    bullets: ["Cập nhật giá trị mới trong ứng dụng."],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch;

      // 1) User already viewed Changes summary -> Groq cached
      const s1 = await summarizeSessionChanges(dir, sid, {
        keys: [{ key: "k1", provider: "groq" }],
        fetchImpl: fakeFetch,
      });
      assert.equal(s1.source, "groq");
      assert.equal(calls, 1);

      // 2) Timeline capture reuses cached Groq summary with 0 extra calls
      const cap1 = captureTimelinePoint(dir, sid, { trigger: "turn" });
      assert.equal(cap1.created, true);
      assert.equal(cap1.point?.groq?.source, "groq");
      assert.equal(cap1.point?.label, "Đổi cấu hình phiên sang mức 1.");
      assert.equal(calls, 1);

      // 3) New edit WITHOUT opening Changes -> placeholder 0 token first
      writeFileSync(path.join(dir, "app.ts"), "export const v = 200;\n");
      const cap2 = captureTimelinePoint(dir, sid, { trigger: "turn" });
      assert.equal(cap2.created, true);
      assert.equal(cap2.point?.groq, undefined);
      assert.equal(calls, 1);

      // 4) User clicks old checkpoint -> summarizes once and persists to disk
      const sum1 = await summarizeTimelinePoint(sid, cap2.point!.pointId, {
        keys: [{ key: "k1", provider: "groq" }],
        fetchImpl: fakeFetch,
      });
      assert.ok(sum1);
      assert.equal(sum1.cached, false);
      assert.equal(sum1.point.groq?.source, "groq");
      assert.equal(calls, 2);

      // 5) Second click reads persisted summary from disk -> 0 calls
      const sum2 = await summarizeTimelinePoint(sid, cap2.point!.pointId, {
        keys: [{ key: "k1", provider: "groq" }],
        fetchImpl: fakeFetch,
      });
      assert.ok(sum2);
      assert.equal(sum2.cached, true);
      assert.equal(calls, 2);
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
