// One per tab. The existing per-chat and terminal streams still carry their content.
type Topic = "sessions" | "chats" | "quota" | "plans" | "conductor" | "approvals";
type Listener = (topics?: Topic[]) => void;
const listeners = new Set<Listener>();
const FALLBACK_MS = 30_000;
const FIRST_RETRY_MS = 1000;
const STALE_MS = 45_000; // three missed 15 s heartbeats
let source: EventSource | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;
let fallback: ReturnType<typeof setInterval> | undefined;
let delay = FIRST_RETRY_MS;
let initialized = false;

function notify(topics?: Topic[]) {
  initialized = true;
  for (const listener of listeners) listener(topics);
}

function offline() {
  source?.close();
  source = undefined;
  clearTimeout(timeout);
  if (!initialized) notify();
  fallback ??= setInterval(() => notify(), FALLBACK_MS);
  if (typeof EventSource !== "undefined") {
    retry = setTimeout(connect, delay);
    delay = Math.min(delay * 2, FALLBACK_MS);
  }
}

function connect() {
  if (typeof EventSource === "undefined") return offline();
  try {
    source = new EventSource("/api/events");
  } catch {
    return offline();
  }
  const stream = source;
  const heartbeat = () => {
    clearTimeout(timeout);
    timeout = setTimeout(offline, STALE_MS);
  };
  // A buffering proxy must not hold the initial snapshot hostage.
  timeout = setTimeout(() => {
    if (!initialized) notify();
    heartbeat();
  }, FIRST_RETRY_MS);
  stream.onerror = () => { if (source === stream) offline(); };
  stream.onopen = () => {
    if (source !== stream) return;
    heartbeat();
    clearInterval(fallback);
    fallback = undefined;
    delay = FIRST_RETRY_MS;
    notify(); // subscribe before reading; also closes the gap after any disconnect
  };
  stream.addEventListener("ping", () => { if (source === stream) heartbeat(); });
  stream.onmessage = event => {
    if (source !== stream) return;
    heartbeat();
    try {
      const data = JSON.parse(event.data);
      if (Array.isArray(data?.topics)) notify(data.topics);
    } catch { /* ignore malformed frames */ }
  };
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    connect();
  } else if (initialized) listener();
  return () => {
    if (!listeners.delete(listener) || listeners.size) return;
    source?.close();
    source = undefined;
    clearTimeout(timeout);
    clearTimeout(retry);
    clearInterval(fallback);
    fallback = undefined;
    initialized = false;
    delay = FIRST_RETRY_MS;
  };
}

/** Manual actions and incoming events share the same queue for each resource. */
export function boardResource(topics: Topic[], load: (changed: ReadonlySet<Topic>) => Promise<void>) {
  let active: Promise<void> | undefined;
  let pending = new Set<Topic>();
  let subscribed = false;
  let recovery: ReturnType<typeof setTimeout> | undefined;

  async function run() {
    do {
      // A partial notification can supersede a retry only if it also reloads the failed list.
      const changed = recovery ? new Set(topics) : pending;
      pending = new Set();
      clearTimeout(recovery);
      recovery = undefined;
      try {
        await load(changed);
      } catch {
        // A snapshot request can fail while SSE is still healthy.
        if (subscribed && !fallback) recovery = setTimeout(() => {
          if (!fallback) void refresh();
        }, FALLBACK_MS);
      }
    } while (pending.size);
    active = undefined;
  }
  function enqueue(changed: Topic[]) {
    for (const topic of changed) pending.add(topic);
    return active ??= run();
  }
  const refresh = () => enqueue(topics);
  return {
    refresh,
    subscribe() {
      subscribed = true;
      const off = subscribe(changed => {
        const relevant = changed ? topics.filter(topic => changed.includes(topic)) : topics;
        if (relevant.length) void enqueue(relevant);
      });
      return () => { subscribed = false; pending.clear(); clearTimeout(recovery); off(); };
    },
  };
}
