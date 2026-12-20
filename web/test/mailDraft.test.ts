import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mailDraft } from "../src/lib/mailDraft.ts";

test("a send finishing after a group reopens clears only its own draft", async () => {
  const a = mailDraft("terminal:a");
  const b = mailDraft("chat:b");
  a.edit("first"); b.edit("second");
  let finish!: () => void;
  const sending = a.send(() => new Promise<void>(resolve => { finish = resolve; }));
  assert.equal(mailDraft("terminal:a").snapshot().sending, true);
  await a.send(() => assert.fail("duplicate delivery"));
  finish(); await sending;
  assert.equal(a.snapshot().text, "");
  assert.equal(b.snapshot().text, "second");
});
test("failed delivery keeps the original text for retry", async () => {
  const draft = mailDraft("terminal:retry");
  draft.edit(" hello ");
  await draft.send(async () => { throw new Error("offline"); });
  assert.deepEqual(draft.snapshot(), {text:" hello ", error:"offline", sending:false});
  await draft.send(async text => { assert.equal(text, "hello"); });
  assert.equal(draft.snapshot().text, "");
});
