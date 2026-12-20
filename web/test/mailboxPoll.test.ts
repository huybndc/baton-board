// Weak mobile network (19/12): the board asked every mailbox ever seen on a report (~170 on Huy's machine)
// every 2.5 s, 4,104 requests a minute. Only live heads and open reports need that pace.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COLD_MAILBOX_MS, mailboxIds, pollIds } from "../src/lib/mailboxPoll.ts";

const board = (head: string, state: "working" | "ready" | "accepted" | "returned" | "skipped", ownerHead?: string) => ({ head, state, ownerHead });

test("live heads and open reports are polled often, finished reports rarely", () => {
  const { hot, cold } = mailboxIds(["h1", "h2"], [
    board("chat:h1", "ready", "h1"), board("w1", "working"), board("old1", "accepted", "h9"), board("old2", "skipped"), board("h2", "returned"),
  ], head => (head === "w1" ? "h3" : head));
  assert.deepEqual(hot, ["h1", "h2", "chat:h1", "w1", "h3"]);
  assert.deepEqual(cold, ["old1", "h9", "old2"]);
});

test("an id that is both live and finished is only polled as live", () => {
  const { hot, cold } = mailboxIds(["h1"], [board("h1", "accepted")], h => h);
  assert.deepEqual(hot, ["h1"]);
  assert.deepEqual(cold, []);
});

test("cold mailboxes join the first poll, then once per COLD_MAILBOX_MS", () => {
  assert.deepEqual(pollIds(["a"], ["b"], 1000, 0), { ids: ["a", "b"], withCold: true });
  assert.deepEqual(pollIds(["a"], ["b"], 1000 + COLD_MAILBOX_MS - 1, 1000), { ids: ["a"], withCold: false });
  assert.deepEqual(pollIds(["a"], ["b"], 1000 + COLD_MAILBOX_MS, 1000), { ids: ["a", "b"], withCold: true });
  assert.ok(COLD_MAILBOX_MS >= 30_000);
});
