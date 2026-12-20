import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-spawn-"));
const socket = `baton-spawn-test-${process.pid}`;
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = socket;

const { spawnSession, killSession, hasSession } = await import("../src/tmux.ts");

const realTmux = execFileSync("which", ["tmux"], { encoding: "utf8" }).trim();
const savedPath = process.env.PATH ?? "";

after(() => {
  process.env.PATH = savedPath;
  try {
    execFileSync(realTmux, ["-L", socket, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const spec = (id: string) => ({ id, cwd: tmp, argv: ["cat"], env: {} });

/** Puts a `tmux` first on PATH whose first `failures` new-session calls fail; returns how many were made. */
function flakyTmux(failures: number): () => number {
  const dir = mkdtempSync(path.join(tmp, "flaky-"));
  const log = path.join(dir, "new-session.log");
  writeFileSync(log, "");
  writeFileSync(
    path.join(dir, "tmux"),
    `#!/bin/sh
case " $* " in
  *" new-session "*)
    echo x >> ${JSON.stringify(log)}
    [ "$(wc -l < ${JSON.stringify(log)})" -le ${failures} ] && { echo "server exited unexpectedly" >&2; exit 1; }
    ;;
esac
exec ${JSON.stringify(realTmux)} "$@"
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${savedPath}`;
  return () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;
}

test("spawn: one failed new-session is retried", () => {
  const attempts = flakyTmux(1);
  assert.equal(spawnSession(spec("retry-once")), true);
  assert.equal(attempts(), 2);
  assert.equal(hasSession("retry-once"), true);
  killSession("retry-once");
});

test("spawn: gives up after the second failure", () => {
  const attempts = flakyTmux(2);
  assert.equal(spawnSession(spec("retry-never")), false);
  assert.equal(attempts(), 2);
  assert.equal(hasSession("retry-never"), false);
});

test("spawn: opening right after closing the last session works", () => {
  process.env.PATH = savedPath;
  // Real race, so only probabilistic: without the retry 1 in 80 to 400 rounds failed (tmux 3.6, WSL2).
  for (let i = 0; i < 400; i++) {
    assert.equal(spawnSession(spec(`a-${i}`)), true, `first session, round ${i}`);
    killSession(`a-${i}`);
    assert.equal(spawnSession(spec(`b-${i}`)), true, `right after closing the last one, round ${i}`);
    killSession(`b-${i}`);
  }
});
