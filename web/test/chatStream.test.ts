// Weak mobile network (19/12): a dialog stopped updating for good when the stream got one HTTP error
// (tailscale serve answers 502 while core restarts), or when the connection went silent after a network
// switch. The stream must reopen by itself, from the last event it showed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_STALE_MS, followChat } from "../src/lib/chatStream.ts";

type Handler = ((e: { data: string }) => void) | null;
class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: Handler = null;
  named = new Map<string, (e: { data: string }) => void>();
  url: string;
  constructor(url: string) { this.url = url; FakeSource.all.push(this); }
  addEventListener(name: string, fn: (e: { data: string }) => void) { this.named.set(name, fn); }
  close() { this.closed = true; this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(); }
  event(seq: number) { this.onmessage?.({ data: JSON.stringify({ seq, at: 0, t: "text", text: "x" + seq }) }); }
  fail(closed: boolean) { this.readyState = closed ? 2 : 0; this.onerror?.(); }
}

function clock() {
  let now = 0, id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms: number) => { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout: (t: number | undefined) => { if (t !== undefined) timers.delete(t); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]); now = next[1].at; next[1].fn();
      }
      now = end;
    },
  };
}

function start(since = 4) {
  FakeSource.all = [];
  const c = clock();
  const seen: number[] = [];
  const stop = followChat(s => `/events?since=${s}`, since, { event: e => seen.push(e.seq), status: () => {} },
    { open: url => new FakeSource(url) as never, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  return { c, seen, stop, last: () => FakeSource.all.at(-1)! };
}

test("an HTTP error that closes the stream reopens it from the last event", () => {
  const { c, seen, last } = start();
  last().open(); last().event(5); last().event(6);
  last().fail(true);
  assert.equal(FakeSource.all.length, 1);
  c.advance(1000);
  assert.equal(FakeSource.all.length, 2);
  assert.equal(last().url, "/events?since=6");
  last().fail(true); c.advance(1000);
  assert.equal(FakeSource.all.length, 2, "backs off after a second failure");
  c.advance(1000);
  assert.equal(FakeSource.all.length, 3);
  last().open(); last().event(7);
  assert.deepEqual(seen, [5, 6, 7]);
});

test("a reconnect the browser handles itself is left alone", () => {
  const { c, last } = start();
  last().open();
  last().fail(false);
  c.advance(5000);
  assert.equal(FakeSource.all.length, 1);
});

test("a stream silent past CHAT_STALE_MS is replaced; pings keep it", () => {
  const { c, last } = start();
  last().open(); last().event(5);
  c.advance(CHAT_STALE_MS - 1000);
  last().named.get("ping")?.({ data: "{}" });
  c.advance(CHAT_STALE_MS - 1000);
  assert.equal(FakeSource.all.length, 1);
  c.advance(2000);
  assert.equal(FakeSource.all[0].closed, true);
  assert.equal(FakeSource.all.length, 2);
  assert.equal(last().url, "/events?since=5");
});

test("stop closes the stream and cancels every timer", () => {
  const { c, stop, last } = start();
  last().open(); last().fail(true);
  stop();
  c.advance(10 * CHAT_STALE_MS);
  assert.equal(FakeSource.all.length, 1);
  assert.equal(FakeSource.all[0].closed, true);
});

test("a broken frame is skipped", () => {
  const { seen, last } = start();
  last().open();
  last().onmessage?.({ data: "{oops" });
  last().event(5);
  assert.deepEqual(seen, [5]);
});
