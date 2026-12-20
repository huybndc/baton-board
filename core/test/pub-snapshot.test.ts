import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("PUB snapshot exposes only safe fields and reports collection failures", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-pub-"));
  const oldPath = process.env.PATH;
  const oldHome = process.env.BATON_HOME;
  process.env.BATON_HOME = tmp;
  process.env.PATH = `${tmp}:${oldPath ?? ""}`;
  const id = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const metadata = path.join(tmp, "baton-core-sessions.json");
  writeFileSync(metadata, '{"private":"unchanged"}');
  // Keep the same empty quota cache for both requests, even on a logged-in host.
  writeFileSync(path.join(tmp, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(path.join(tmp, "agy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(path.join(tmp, "tmux"), `#!/bin/sh
shift 2
case "$1" in
  list-panes)
    if test -f "$BATON_HOME/error"; then cat "$BATON_HOME/error" >&2; exit 1; fi
    cat "$BATON_HOME/list";;
  capture-pane)
    case "$*" in
      *${id}*) printf 'Do you want to proceed?\\nPRIVATE PROMPT\\n';;
      *) exit 1;;
    esac;;
  *) exit 1;;
esac
`, { mode: 0o755 });
  writeFileSync(path.join(tmp, "list"), [
    `mt-${id}\tclaude\t\t1700000100`,
    `mt-${id}\tclaude\t\t1700000100`,
    `mt-${other}\tunknown-agent\t\t0`,
    "mt-not-a-uuid\tclaude\t\t1700000100",
    "mt-33333333-3333-4333-8333-333333333333\tclaude\tlogin\t1700000100",
  ].join("\n"));
  const { createServer } = await import("../src/server.ts");
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  const get = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/pub/snapshot`);
    assert.equal(res.status, 200);
    return await res.json() as { schemaVersion: number; source: string; generatedAt: string; health: { baton: string }; items: unknown[]; quotaResets: Array<{ key: string; resetAt: string | null; resetSource: string | null }> };
  };
  try {
    const snapshot = await get();
    assert.equal(snapshot.schemaVersion, 1);
    assert.equal(snapshot.source, "baton");
    assert.ok(snapshot.quotaResets.some(row => row.key === "codex"));
    for (const row of snapshot.quotaResets) {
      assert.deepEqual(Object.keys(row).sort(), ["key", "resetAt", "resetSource"]);
      assert.equal(row.resetAt === null, row.resetSource === null);
    }
    const status = await (await fetch(`http://127.0.0.1:${port}/api/baton/status`)).json();
    for (const row of snapshot.quotaResets) {
      const agent = status.agents.find((a: { key: string }) => a.key === row.key);
      assert.ok(agent);
      assert.equal(agent.resetAt, row.resetAt);
      assert.equal(agent.resetSource, row.resetSource);
    }
    assert.match(snapshot.generatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.deepEqual(snapshot.health, { baton: "stale" });
    assert.deepEqual(snapshot.items, [
      { id, kind: "agent-session", status: "waiting", agent: "claude", attention: "approval", activityAt: "2023-11-14T22:15:00.000Z" },
      { id: other, kind: "agent-session", status: "unknown", agent: null, attention: null },
    ]);
    assert.equal(JSON.stringify(snapshot).includes("PRIVATE"), false);
    assert.equal(readFileSync(metadata, "utf8"), '{"private":"unchanged"}');

    const named = JSON.stringify({
      [id]: { agent: "claude", cwd: "/home/u/projects/Beta", prompt: "Sửa lỗi đồng bộ model. PRIVATE rest", createdAt_ms: 1700000000000 },
      [other]: { agent: "codex", cwd: "/home/u/projects/baton_old/web", prompt: "", createdAt_ms: 1700000000000, title: "  Đặt   tên riêng  " },
    });
    writeFileSync(metadata, named);
    const detailed = (await get()).items as Array<Record<string, unknown>>;
    assert.deepEqual(
      detailed.map(({ title, project, startedAt }) => ({ title, project, startedAt })),
      [
        { title: "Sửa lỗi đồng bộ model.", project: "Beta", startedAt: "2023-11-14T22:13:20.000Z" },
        { title: "Đặt tên riêng", project: "Baton web", startedAt: "2023-11-14T22:13:20.000Z" },
      ],
    );
    assert.equal(JSON.stringify(detailed).includes("PRIVATE"), false);
    assert.equal(JSON.stringify(detailed).includes("/home/"), false);
    assert.equal(readFileSync(metadata, "utf8"), named);

    writeFileSync(path.join(tmp, "list"), `mt-${id}\tclaude\t\t1700000100\n`);
    assert.deepEqual((await get()).health, { baton: "ok" });
    rmSync(path.join(tmp, "list"));
    const failed = await get();
    assert.deepEqual(failed.health, { baton: "unavailable" });
    assert.deepEqual(failed.items, []);
    assert.equal(readFileSync(metadata, "utf8"), named);

    const chat = path.join(tmp, "chat");
    mkdirSync(chat);
    const dialog = "44444444-4444-4444-8444-444444444444";
    const meta = { id: dialog, agent: "codex", cwd: "/home/u/projects/Beta", title: "Sửa lịch", createdAt: 1700000000000 };
    writeFileSync(path.join(chat, dialog + ".meta.json"), JSON.stringify(meta));
    writeFileSync(path.join(chat, other + ".meta.json"), JSON.stringify({ ...meta, id: other, closed: true }));
    writeFileSync(path.join(chat, dialog + ".jsonl"), JSON.stringify({ t: "user", text: "PRIVATE", at: 1700000100000 }));
    const expected = {
      id: dialog, kind: "agent-session", status: "idle", agent: "codex", attention: "error",
      title: "Sửa lịch", project: "Beta", startedAt: "2023-11-14T22:13:20.000Z", activityAt: "2023-11-14T22:15:00.000Z",
    };
    const error = path.join(tmp, "error");
    for (const message of ["no server running on /tmp/tmux-1000/test", "error connecting to /tmp/tmux-1000/test (No such file or directory)"]) {
      writeFileSync(error, message);
      const dialogs = await get();
      assert.deepEqual(dialogs.health, { baton: "ok" });
      assert.deepEqual(dialogs.items, [expected]);
    }
    writeFileSync(error, "error connecting to /tmp/tmux-1000/test (Permission denied)");
    const partial = await get();
    assert.deepEqual(partial.health, { baton: "stale" });
    assert.deepEqual(partial.items, [expected]);

    rmSync(error);
    writeFileSync(path.join(tmp, "list"), `mt-${id}\tclaude\t\t1700000100\n`);
    const mixed = await get();
    assert.deepEqual(mixed.health, { baton: "ok" });
    assert.deepEqual(mixed.items, [detailed[0], expected]);
    assert.equal(readFileSync(metadata, "utf8"), named);

    writeFileSync(error, "no server running on /tmp/tmux-1000/test");
    const linked = JSON.stringify({ [id]: { ...JSON.parse(named)[id], dialog: { id: dialog, offset: 0, nativeId: other } } });
    writeFileSync(metadata, linked);
    assert.deepEqual((await get()).items, [expected]);
    assert.equal(readFileSync(metadata, "utf8"), linked, "PUB must not import terminal history");
    rmSync(path.join(chat, dialog + ".meta.json"));
    const empty = await get();
    assert.deepEqual(empty.health, { baton: "ok" });
    assert.deepEqual(empty.items, []);
    rmSync(chat, { recursive: true });
    writeFileSync(chat, "not a directory");
    assert.deepEqual((await get()).health, { baton: "unavailable" });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldHome === undefined) delete process.env.BATON_HOME; else process.env.BATON_HOME = oldHome;
    rmSync(tmp, { recursive: true, force: true });
  }
});
