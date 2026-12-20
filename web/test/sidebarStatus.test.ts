import assert from "node:assert/strict";
import test from "node:test";
import { sidebarStatus } from "../src/linear/sidebarStatus.ts";

test("session and internal head use their own state even with reports and active children", () => {
  for (const status of ["running", "idle", "review", "error", "quota", "interrupted", "standby"] as const) {
    assert.equal(sidebarStatus(status), status);
    assert.equal(sidebarStatus(status, { running: 1, asks: 1 }, "online", 1), status);
  }
});

test("external head shows questions or reports before activity", () => {
  assert.equal(sidebarStatus(undefined, { running: 1, asks: 1 }, "online"), "review");
  assert.equal(sidebarStatus(undefined, { running: 1, asks: 0 }, "listen", 1), "review");
});

test("external head follows mailbox presence or running children", () => {
  const quiet = { running: 0, asks: 0 };
  for (const presence of ["online", "hook", "listen"] as const) {
    assert.equal(sidebarStatus(undefined, quiet, presence), "running");
  }
  assert.equal(sidebarStatus(undefined, { running: 1, asks: 0 }, "offline"), "running");
  assert.equal(sidebarStatus(undefined, quiet, "offline"), "idle");
  assert.equal(sidebarStatus(undefined, quiet), "idle");
});
