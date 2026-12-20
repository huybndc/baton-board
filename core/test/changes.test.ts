import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ChangesError,
  normalizeRepoRelPath,
  parseNumstatZ,
  parsePorcelainZ,
  sessionChanges,
  sessionFileDiff,
  utf8Slice,
} from "../src/changes.ts";

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-changes-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  writeFileSync(path.join(dir, "README.md"), "line 1\nline 2\nline 3\n");
  writeFileSync(path.join(dir, "keep.txt"), "hello\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("changes — unit", () => {
  it("returns isRepo=false for non-git directory", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "baton-nogit-"));
    try {
      const res = sessionChanges(dir, "sess-1");
      assert.equal(res.isRepo, false);
      assert.equal(res.clean, true);
      assert.deepEqual(res.files, []);
      assert.throws(() => sessionFileDiff(dir, "sess-1", "a.txt"), (err: unknown) => err instanceof ChangesError && err.status === 400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists modified, staged, untracked, renamed, binary and Unicode files with accurate stats", () => {
    const dir = makeTempRepo();
    try {
      writeFileSync(path.join(dir, "README.md"), "line 1\nline 2 edited\nline 3\nline 4\n");
      mkdirSync(path.join(dir, "ghi chú"), { recursive: true });
      writeFileSync(path.join(dir, "ghi chú", "bài học.md"), "dòng 1\ndòng 2\n");
      writeFileSync(path.join(dir, "img.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      execFileSync("git", ["mv", "keep.txt", "renamed.txt"], { cwd: dir, stdio: "ignore" });

      const res = sessionChanges(dir, "sess-2");
      assert.equal(res.isRepo, true);
      assert.equal(res.branch, "main");
      assert.equal(res.clean, false);
      assert.equal(res.truncated, false);

      const byPath = new Map(res.files.map((f) => [f.path, f]));
      const readme = byPath.get("README.md");
      assert.ok(readme);
      assert.equal(readme.status, "modified");
      assert.equal(readme.additions, 2);
      assert.equal(readme.deletions, 1);
      assert.equal(readme.binary, false);

      const vn = byPath.get("ghi chú/bài học.md");
      assert.ok(vn);
      assert.equal(vn.status, "untracked");
      assert.equal(vn.untracked, true);
      assert.equal(vn.additions, 2);
      assert.equal(vn.deletions, 0);

      const bin = byPath.get("img.bin");
      assert.ok(bin);
      assert.equal(bin.binary, true);

      const ren = byPath.get("renamed.txt");
      assert.ok(ren);
      assert.equal(ren.status, "renamed");
      assert.equal(ren.oldPath, "keep.txt");
      assert.equal(ren.staged, true);

      const diffMod = sessionFileDiff(dir, "sess-2", "README.md");
      assert.equal(diffMod.status, "modified");
      assert.equal(diffMod.binary, false);
      assert.match(diffMod.diff, /\+line 2 edited/);
      assert.match(diffMod.diff, /\+line 4/);

      const diffUntracked = sessionFileDiff(dir, "sess-2", "ghi chú/bài học.md");
      assert.equal(diffUntracked.status, "untracked");
      assert.match(diffUntracked.diff, /\+dòng 1/);
      assert.match(diffUntracked.diff, /\+dòng 2/);

      const diffBin = sessionFileDiff(dir, "sess-2", "img.bin");
      assert.equal(diffBin.binary, true);
      assert.equal(diffBin.diff, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks path traversal, absolute paths, nested .git paths, and symlinks escaping repo", () => {
    const dir = makeTempRepo();
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), "baton-outside-"));
    try {
      const secretFile = path.join(outsideDir, "secret.txt");
      writeFileSync(secretFile, "TOP_SECRET_CONTENT\n");
      symlinkSync(secretFile, path.join(dir, "leak.txt"));
      symlinkSync(path.join(dir, ".git", "config"), path.join(dir, "gitlink.txt"));

      for (const bad of [
        "",
        "../etc/passwd",
        "/etc/passwd",
        ".git/config",
        "sub/.git/config",
        "a/../../outside.txt",
        "foo\0bar",
        "leak.txt",
        "gitlink.txt",
      ]) {
        assert.throws(
          () => normalizeRepoRelPath(dir, bad),
          (err: unknown) => err instanceof ChangesError && err.status === 400,
          `expected 400 for ${JSON.stringify(bad)}`,
        );
      }

      // sessionChanges must not crash or read outside symlink content
      const changes = sessionChanges(dir, "sess-sym");
      const leakEntry = changes.files.find((f) => f.path === "leak.txt");
      assert.ok(leakEntry);
      assert.equal(leakEntry.additions, 0);
      assert.throws(
        () => sessionFileDiff(dir, "sess-sym", "leak.txt"),
        (err: unknown) => err instanceof ChangesError && err.status === 400,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("handles unborn git repository including AM (staged then modified again) accurately", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "baton-unborn-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
      writeFileSync(path.join(dir, "first.ts"), "export const x = 1;\n");
      execFileSync("git", ["add", "first.ts"], { cwd: dir, stdio: "ignore" });
      // Modify again after staging (AM state)
      writeFileSync(path.join(dir, "first.ts"), "export const x = 1;\nexport const y = 2;\n");

      const res = sessionChanges(dir, "sess-unborn");
      assert.equal(res.isRepo, true);
      assert.equal(res.branch, "main");
      assert.equal(res.files.length, 1);
      assert.equal(res.files[0].status, "added");
      assert.equal(res.files[0].additions, 2);
      assert.equal(res.files[0].deletions, 0);

      const diff = sessionFileDiff(dir, "sess-unborn", "first.ts");
      assert.equal(diff.status, "added");
      assert.match(diff.diff, /\+export const x = 1;/);
      assert.match(diff.diff, /\+export const y = 2;/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("truncates large diffs (> 128KB and > 4MB ENOBUFS), avoids broken UTF-8, and caps > 200 files", () => {
    const dir = makeTempRepo();
    try {
      // > 4MB tracked diff to exercise ENOBUFS handling
      const hugeLine = "Tiếng Việt có dấu 1234567890 ".repeat(40) + "\n";
      writeFileSync(path.join(dir, "README.md"), hugeLine.repeat(4000));
      const diffHuge = sessionFileDiff(dir, "sess-huge", "README.md");
      assert.equal(diffHuge.truncated, true);
      assert.ok(diffHuge.diff.length > 0);
      assert.ok(!diffHuge.diff.includes("\uFFFD"), "should not split multi-byte UTF-8");

      // > 200 untracked files cap
      mkdirSync(path.join(dir, "many"), { recursive: true });
      for (let i = 0; i < 205; i++) {
        writeFileSync(path.join(dir, "many", `f${i}.txt`), "a\n");
      }
      const res = sessionChanges(dir, "sess-many");
      assert.equal(res.truncated, true);
      assert.equal(res.files.length, 200);
      assert.ok(res.summary.files >= 205);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("utf8Slice never emits replacement char on Vietnamese multi-byte boundaries", () => {
    const buf = Buffer.from("Tiếng Việt có dấu rất rõ ràng", "utf8");
    for (let max = 1; max < buf.length; max++) {
      const { text, truncated } = utf8Slice(buf, max);
      assert.equal(truncated, true);
      assert.ok(!text.includes("\uFFFD"), `replacement char at max=${max}`);
      assert.ok(Buffer.byteLength(text, "utf8") <= max);
    }
  });

  it("parses porcelain -z and numstat -z rename records", () => {
    const entries = parsePorcelainZ("R  new name.ts\0old name.ts\0 M a.ts\0");
    assert.deepEqual(entries, [
      { x: "R", y: " ", path: "new name.ts", oldPath: "old name.ts" },
      { x: " ", y: "M", path: "a.ts" },
    ]);
    const stats = parseNumstatZ("3\t1\t\0old.ts\0new.ts\0-\t-\timg.png\0");
    assert.deepEqual(stats.get("new.ts"), { additions: 3, deletions: 1, binary: false });
    assert.deepEqual(stats.get("img.png"), { additions: 0, deletions: 0, binary: true });
  });
});

describe("changes — HTTP routes", () => {
  it("serves terminal sessions, chat meta sessions, rejects bad paths and malformed URI encodings", async () => {
    const batonHome = mkdtempSync(path.join(os.tmpdir(), "baton-home-changes-"));
    const repoDir = makeTempRepo();
    const prevHome = process.env.BATON_HOME;
    process.env.BATON_HOME = batonHome;
    try {
      writeFileSync(path.join(repoDir, "README.md"), "line 1\nchanged\nline 3\n");
      const termId = "11111111-1111-4111-8111-111111111111";
      const chatId = "33333333-3333-4333-8333-333333333333";
      writeFileSync(
        path.join(batonHome, "baton-core-sessions.json"),
        JSON.stringify({
          [termId]: { id: termId, agent: "codex", cwd: repoDir, prompt: "test", createdAt_ms: Date.now() },
        }),
      );
      // Chat-only session (NOT in baton-core-sessions.json) to exercise readChatMeta
      mkdirSync(path.join(batonHome, "chat"), { recursive: true });
      writeFileSync(
        path.join(batonHome, "chat", `${chatId}.meta.json`),
        JSON.stringify({ id: chatId, agent: "claude", cwd: repoDir, title: "Chat test", createdAt: Date.now() }),
      );

      const { createServer } = await import("../src/server.ts");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      try {
        const r1 = await fetch(`${base}/api/session/${termId}/changes`);
        assert.equal(r1.status, 200);
        const body1 = (await r1.json()) as { isRepo: boolean; files: { path: string }[] };
        assert.equal(body1.isRepo, true);
        assert.equal(body1.files[0]?.path, "README.md");

        // Chat-only session via chat:<uuid> prefix exercises readChatMeta
        const rChat = await fetch(`${base}/api/session/chat:${chatId}/changes`);
        assert.equal(rChat.status, 200);
        const bodyChat = (await rChat.json()) as { sessionId: string; files: { path: string }[] };
        assert.equal(bodyChat.sessionId, chatId);
        assert.equal(bodyChat.files[0]?.path, "README.md");

        const rChatDiff = await fetch(`${base}/api/session/chat:${chatId}/changes/diff?path=README.md`);
        assert.equal(rChatDiff.status, 200);
        const bodyChatDiff = (await rChatDiff.json()) as { diff: string };
        assert.match(bodyChatDiff.diff, /\+changed/);

        // Path traversal blocked with 400
        const rBad = await fetch(`${base}/api/session/${termId}/changes/diff?path=../secret`);
        assert.equal(rBad.status, 400);

        // Malformed URI encoding returns 400 instead of 500
        const rUri = await fetch(`${base}/api/session/%E0%A4%A/changes`);
        assert.equal(rUri.status, 400);

        // Unknown session returns 404
        const r404 = await fetch(`${base}/api/session/22222222-2222-4222-8222-222222222222/changes`);
        assert.equal(r404.status, 404);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      if (prevHome === undefined) delete process.env.BATON_HOME;
      else process.env.BATON_HOME = prevHome;
      rmSync(batonHome, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
