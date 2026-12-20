// Weak mobile network (19/12): a request on a stalled connection never settled, so the board's refresh
// queue and the composer's "đang gửi" stayed stuck; and a message whose reply was lost was sent twice
// when Huy pressed Gửi again.
import assert from "node:assert/strict";
import { test } from "node:test";
const { fetchJson, sendChat } = await import("../src/lib/batonApi.ts");

type Call = { url: string; init: RequestInit };
function fakeFetch(answer: (c: Call) => Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => { const c = { url, init }; calls.push(c); return answer(c); }) as typeof fetch;
  return calls;
}
const ok = () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } }));
const hang = (c: Call) => new Promise<Response>((_, reject) => c.init.signal?.addEventListener("abort", () => reject(c.init.signal!.reason)));

test("every request carries a deadline, also when the caller passes its own signal", async () => {
  const calls = fakeFetch(ok);
  await fetchJson("/api/x");
  const mine = new AbortController();
  await fetchJson("/api/y", { signal: mine.signal });
  assert.ok(calls[0].init.signal, "default deadline");
  assert.ok(calls[1].init.signal && calls[1].init.signal !== mine.signal);
  fakeFetch(hang);
  const pending = fetchJson("/api/z", { signal: mine.signal });
  mine.abort();
  await assert.rejects(pending);
});

test("a stalled request fails with a plain message instead of hanging", async () => {
  fakeFetch(hang);
  const started = Date.now();
  await assert.rejects(fetchJson("/api/x", undefined, 50), /Mạng chậm/);
  assert.ok(Date.now() - started < 2000);
});

test("resending the same message after a lost reply reuses its id; a new message gets a new one", async () => {
  let lose = true;
  const calls = fakeFetch(c => (lose ? hang(c) : ok()));
  await assert.rejects(sendChat("c1", "chạy test", [], undefined, 50));
  lose = false;
  await sendChat("c1", "chạy test", [], undefined, 50);
  await sendChat("c1", "chạy test", [], undefined, 50);
  await sendChat("c2", "chạy test", [], undefined, 50);
  const ids = calls.map(c => JSON.parse(String(c.init.body)).clientId as string);
  assert.ok(ids.every(id => typeof id === "string" && id.length >= 8), JSON.stringify(ids));
  assert.equal(ids[0], ids[1], "retry after a lost reply is the same message");
  assert.notEqual(ids[1], ids[2], "sending the same text again after success is a new message");
  assert.notEqual(ids[2], ids[3]);
});
