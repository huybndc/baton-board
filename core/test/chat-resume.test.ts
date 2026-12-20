// Weak mobile network (19/12): EventSource reconnects with the same `?since=` it first opened with and
// sends the last id it saw in Last-Event-ID. The resume point must be the later of the two, or every
// reconnect replays the whole dialog since the page opened.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.BATON_HOME = mkdtempSync(path.join(tmpdir(), "baton-resume-"));
process.env.BATON_TMUX_SOCKET = "resume-" + process.pid;
const { streamSince } = await import("../src/chatRoutes.ts");

test("a reconnect resumes after the last event the browser saw", () => {
  assert.equal(streamSince("5", "120"), 120);
  assert.equal(streamSince("5", undefined), 5);
  assert.equal(streamSince(null, "7"), 7);
  assert.equal(streamSince("40", "7"), 40);
});

test("junk in either place is ignored", () => {
  assert.equal(streamSince(null, undefined), 0);
  assert.equal(streamSince("abc", "-3"), 0);
  assert.equal(streamSince("2.5", "1e3"), 0);
  assert.equal(streamSince("9", ["11", "12"]), 9);
});
