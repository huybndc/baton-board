import assert from "node:assert/strict";
import test from "node:test";
import { boardResource } from "../src/lib/boardEvents.ts";

class Stream {
  static all: Stream[] = [];
  closed = false;
  onopen = () => {};
  onerror = () => {};
  onmessage = (_event: { data: string }) => {};
  addEventListener() {}
  constructor(url: string) {
    assert.equal(url, "/api/events");
    Stream.all.push(this);
  }
  close() { this.closed = true; }
  change(...topics: string[]) { this.onmessage({ data: JSON.stringify({ topics }) }); }
}

test("one board stream, targeted reloads, 30s fallback across failed retries and resync on open", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const tick = (ms: number) => t.mock.timers.tick(ms);
  const prev = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Stream });
  t.after(() => Object.assign(globalThis, { EventSource: prev }));
  let sessions = 0, chats = 0;
  const a = boardResource(["sessions", "approvals"], async () => { sessions++; }).subscribe();
  const b = boardResource(["chats"], async () => { chats++; }).subscribe();
  t.after(() => { a(); b(); });
  assert.equal(Stream.all.length, 1);
  const [first] = Stream.all;
  first.onopen();
  await Promise.resolve();
  first.change("sessions", "approvals");
  first.onmessage({ data: "bad frame" });
  await Promise.resolve();
  assert.deepEqual([sessions, chats], [2, 1]);
  first.onerror();
  assert.ok(first.closed);
  tick(1000);
  const second = Stream.all[1];
  second.onerror();
  tick(28_999);
  assert.deepEqual([sessions, chats], [2, 1]);
  tick(1);
  assert.deepEqual([sessions, chats], [3, 2]);
  await Promise.resolve();
  const current = Stream.all.at(-1)!;
  current.onopen();
  await Promise.resolve();
  tick(30_000);
  assert.deepEqual([sessions, chats], [4, 3]);
  a();
  assert.ok(!current.closed);
  current.change("sessions", "chats");
  assert.deepEqual([sessions, chats], [4, 4]);
  b();
  assert.ok(current.closed);
  tick(100_000);
  assert.equal(Stream.all.at(-1), current);
});

test("overlapping reloads keep one trailing read so a stale result never wins", async () => {
  let reads = 0;
  const hold = Promise.withResolvers<void>();
  const data = boardResource(["quota"], async () => {
    if (++reads === 1) await hold.promise;
  });
  const work = Promise.all([data.refresh(), data.refresh(), data.refresh()]);
  assert.equal(reads, 1);
  hold.resolve();
  await work;
  assert.equal(reads, 2);
});

test("missing heartbeat closes a silent stream and reconnects without waiting for a browser error", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const prev = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Stream });
  t.after(() => Object.assign(globalThis, { EventSource: prev }));
  let reads = 0;
  const off = boardResource(["conductor"], async () => { reads++; }).subscribe();
  t.after(off);
  const stream = Stream.all.at(-1)!;
  stream.onopen();
  await Promise.resolve();
  t.mock.timers.tick(45_000);
  assert.ok(stream.closed);
  t.mock.timers.tick(1000);
  const next = Stream.all.at(-1)!;
  assert.notEqual(next, stream);
  next.onopen();
  assert.equal(reads, 2);
});

test("without EventSource an older client gets an initial read and only slow refreshes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const prev = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: undefined });
  t.after(() => Object.assign(globalThis, { EventSource: prev }));
  let reads = 0;
  const off = boardResource(["plans"], async () => { reads++; }).subscribe();
  t.after(off);
  await Promise.resolve();
  t.mock.timers.tick(29_999);
  assert.equal(reads, 1);
  t.mock.timers.tick(1);
  assert.equal(reads, 2);
});

test("coalesce session and chat notifications without splitting a terminal transfer", async t => {
  const prev = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Stream });
  t.after(() => Object.assign(globalThis, { EventSource: prev }));
  const updates: string[][] = [];
  const hold = Promise.withResolvers<void>();
  const board = boardResource(["sessions", "chats"], async changed => {
    updates.push([...changed].sort());
    await hold.promise;
  });
  const off = board.subscribe();
  t.after(off);
  const stream = Stream.all.at(-1)!;
  stream.change("sessions");
  stream.change("chats", "quota");
  stream.change("sessions");
  hold.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates, [["sessions"], ["chats", "sessions"]]);
  await board.refresh();
  assert.deepEqual(updates.at(-1), ["chats", "sessions"]);
});

test("a terminal update cannot cancel recovery of a failed dialog link read", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const prev = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Stream });
  t.after(() => Object.assign(globalThis, { EventSource: prev }));
  const reads: string[][] = [];
  const off = boardResource(["sessions", "chats"], async changed => {
    reads.push([...changed].sort());
    if (reads.length === 1) throw Error("chat snapshot unavailable");
  }).subscribe();
  t.after(off);
  const stream = Stream.all.at(-1)!;
  stream.change("chats");
  await Promise.resolve();
  stream.change("sessions");
  await Promise.resolve();
  t.mock.timers.tick(30_000);
  assert.deepEqual(reads, [["chats"], ["chats", "sessions"]]);
});
