// The live stream of one dialog, kept open on a weak phone network (19/12).
// EventSource gives up for good after one HTTP error (tailscale serve answers 502 while core restarts) and
// never notices a connection that went silent after a network switch. Both used to freeze the dialog.
import type { ChatEvent, ChatStatus } from "./chatModel.ts";

/** Core pings every 15 s; three missed pings mean the connection is dead. */
export const CHAT_STALE_MS = 45_000;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

interface Source {
  readyState: number;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  addEventListener(name: string, fn: (e: { data: string }) => void): void;
  close(): void;
}
export interface StreamDeps {
  open(url: string): Source;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(t: number | undefined): void;
}
const browser: StreamDeps = {
  open: url => new EventSource(url) as unknown as Source,
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: t => window.clearTimeout(t),
};
const CLOSED = 2;

/** Follows `url(since)`; each reopen asks only for events after the last one delivered. Returns stop. */
export function followChat(
  url: (since: number) => string,
  since: number,
  on: { event(e: ChatEvent): void; status(s: ChatStatus): void },
  deps: StreamDeps = browser,
): () => void {
  let last = since;
  let source: Source | null = null;
  let stale: number | undefined;
  let retry: number | undefined;
  let delay = FIRST_RETRY_MS;
  let stopped = false;

  const alive = (): void => {
    deps.clearTimeout(stale);
    stale = deps.setTimeout(reopen, CHAT_STALE_MS);
  };
  function reopen(): void {
    source?.close();
    source = null;
    deps.clearTimeout(stale);
    deps.clearTimeout(retry);
    if (stopped) return;
    retry = deps.setTimeout(connect, delay);
    delay = Math.min(delay * 2, MAX_RETRY_MS);
  }
  function connect(): void {
    if (stopped) return;
    const es = deps.open(url(last));
    source = es;
    alive();
    es.onopen = () => {
      if (source !== es) return;
      delay = FIRST_RETRY_MS;
      alive();
    };
    // CONNECTING: the browser retries by itself (with Last-Event-ID). CLOSED: it gave up, so we retry.
    es.onerror = () => { if (source === es && es.readyState === CLOSED) reopen(); };
    es.addEventListener("ping", () => { if (source === es) alive(); });
    es.addEventListener("status", m => {
      if (source !== es) return;
      alive();
      try {
        on.status(JSON.parse(m.data) as ChatStatus);
      } catch {
        // ignore a broken frame
      }
    });
    es.onmessage = m => {
      if (source !== es) return;
      alive();
      try {
        const e = JSON.parse(m.data) as ChatEvent;
        if (typeof e.seq === "number" && e.seq > last) last = e.seq;
        on.event(e);
      } catch {
        // a broken frame is skipped; the next snapshot repairs it
      }
    };
  }
  connect();
  return () => {
    stopped = true;
    source?.close();
    source = null;
    deps.clearTimeout(stale);
    deps.clearTimeout(retry);
  };
}
