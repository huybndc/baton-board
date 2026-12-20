import assert from "node:assert/strict";
import { test } from "node:test";
import { latestTranscriptReply, readHeadReply } from "../src/lib/headHistory.ts";
import type { TranscriptTurn } from "../src/lib/batonApi";

const turn = (question: string, ...answers: string[]): TranscriptTurn => ({
  at: "2026-12-11T06:54:00Z",
  rows: [{ kind: "user", text: question }, ...answers.map(text => ({ kind: "assistant" as const, text }))],
});
const answered = turn("Kiểm hai mục?", "Một", "Hai");
answered.rows.splice(2, 0, {kind: "tool", text: "stdout"}, {kind: "unknown", text: "debug"});
const pending = turn("Việc kế?", "   ");

test("picks the latest answered turn and joins only its assistant paragraphs in order", () => {
  const rows = latestTranscriptReply([turn("Cũ?", "Cũ"), answered, pending]);
  assert.deepEqual(rows.map(row => [row.author, row.text]), [["huy", "Kiểm hai mục?"], ["head", "Một\n\nHai"]]);
  assert.equal(rows[1].at, Date.parse(answered.at!));
  assert.deepEqual(latestTranscriptReply([pending]), []);
});

test("reads older pages until a reply, then stops", async () => {
  const cursors: (string | null)[] = [];
  const rows = await readHeadReply(async older => {
    cursors.push(older);
    return {view: {status: "ok", truncated: true, turns: older ? [answered] : [pending]}, older: older ? "earlier" : "30"};
  });
  assert.deepEqual(cursors, [null, "30"]);
  assert.equal(rows.at(-1)?.text, "Một\n\nHai");
});

test("a transcript with no answer keeps the pending question and no assistant bubble", async () => {
  const rows = await readHeadReply(async () => ({view: {status: "ok", turns: [pending], truncated: false}, older: null}));
  assert.deepEqual(rows.map(row => [row.author, row.text]), [["huy", "Việc kế?"]]);
  assert.deepEqual(await readHeadReply(async () => ({view: {status: "none"}, older: null})), []);
});

test("an unreadable transcript is not reported as having no reply", async () => {
  for (const status of ["too-large", "not-supported"] as const) {
    await assert.rejects(() => readHeadReply(async () => ({view: {status}, older: null})));
  }
});
