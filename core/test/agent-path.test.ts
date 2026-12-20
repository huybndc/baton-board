import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { agentPath } = await import("../src/agents.ts");

const home = mkdtempSync(path.join(os.tmpdir(), "baton-agentpath-"));
const oldHome = process.env.HOME;
process.env.HOME = home;
after(() => {
  process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
});
const local = () => path.join(home, ".local", "bin");
const shim = "/mnt/c/Users/dev/AppData/Local/Programs/Microsoft VS Code/bin/copilot-shim";

// 2026-12-01: the live server inherited a Windows PATH with VS Code's `copilot-shim/copilot`.
// The shim won over ~/.local/bin/copilot and every new Copilot cell exited with status 127.
test("agentPath puts the user's CLI folders before the Windows folders", () => {
  const parts = agentPath(`/usr/bin:${shim}:/mnt/c/WINDOWS`).split(":");
  assert.ok(parts.indexOf(local()) >= 0);
  assert.ok(parts.indexOf(local()) < parts.indexOf(shim));
  assert.ok(parts.indexOf("/usr/bin") < parts.indexOf(local()));
});

test("agentPath keeps Linux folders first, so a test's fake agents still win", () => {
  const parts = agentPath(`/tmp/fake-agents:/usr/bin:${shim}`).split(":");
  assert.equal(parts[0], "/tmp/fake-agents");
});

test("agentPath moves a CLI folder that sits after a Windows folder, and keeps it once", () => {
  const parts = agentPath(`/usr/bin:${shim}:${local()}`).split(":");
  assert.equal(parts.filter((d) => d === local()).length, 1);
  assert.ok(parts.indexOf(local()) < parts.indexOf(shim));
});

test("agentPath without Windows folders appends the CLI folders as before", () => {
  const parts = agentPath("/a:/b").split(":");
  assert.deepEqual(parts.slice(0, 2), ["/a", "/b"]);
  assert.equal(parts[2], local());
});
