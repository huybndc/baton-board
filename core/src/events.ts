import { mkdirSync, watch, type FSWatcher } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { batonHome } from "./paths.ts";
import { classifyScreen } from "./screen.ts";
import * as tmux from "./tmux.ts";

type Topic = "sessions" | "chats" | "quota" | "conductor" | "approvals" | "plans";

// One core owns a tmux socket and the chat drivers. Share the observer across all tabs.
// Leave room in the 1 s board budget for batching, fetching and rendering.
const SAMPLE_MS = 400;
const BATCH_MS = 40;
const PREVIEW_MS = 3000; // old board cadence, only for changing text while working
const PING_MS = 15_000;
const CLOCK_MS = 30_000; // quota expiry and auto-archive are minute-scale decisions
const clients = new Set<ServerResponse>();
const pending = new Set<Topic>();
let flush: NodeJS.Timeout | undefined;
let stop: (() => void) | undefined;

function send(frame: string) {
  for (const res of clients) {
    // An unread stream must not grow an unbounded buffer. Reconnecting reloads the snapshot.
    if (!res.destroyed && !res.writableEnded && !res.write(frame)) res.destroy();
  }
}

export function boardChanged(...topics: Topic[]) {
  if (!clients.size) return;
  for (const topic of topics) pending.add(topic);
  flush ??= setTimeout(() => {
    flush = undefined;
    send(`data: ${JSON.stringify({ topics: [...pending] })}\n\n`);
    pending.clear();
  }, BATCH_MS);
}

// Terminal output can change without an HTTP request. Read all panes in one batch,
// ignoring spinner frames while busy. A new approval may replace another without
// an intermediate "working" state.
function sample() {
  const ids = tmux.listSessions(true).map(s => s.id).sort();
  const screens = tmux.captureMany(ids, { ansi: true, maxAgeMs: 0 });
  const approvals = [];
  const sessions = [];
  const previews = [];
  for (const id of ids) {
    const screen = screens.get(id) ?? "";
    const s = classifyScreen(screen);
    if (s.attention === "approval") approvals.push([id, screen]);
    sessions.push([id, s.busy, s.attention, s.interactiveMenu, s.busy ? null : s.tail]);
    if (s.busy) previews.push([id, s.tail]);
  }
  return {
    ids: ids.join(), sessions: JSON.stringify(sessions),
    approvals: JSON.stringify(approvals), previews: JSON.stringify(previews),
  };
}

// Atomic renames, external status lines and plan edits bypass HTTP routes.
// Watch the directories, including those first created while a tab is open.
function watchFiles() {
  const home = batonHome();
  const watchers = new Map<string, FSWatcher>();
  const dirs = new Map<string, Topic>([["plans", "plans"], ["chat", "chats"], ["conductor", "conductor"]]);
  function disconnect() {
    // Reopen through normal SSE recovery rather than silently missing writes.
    for (const res of clients) res.destroy();
  }
  function attach(dir: string, topic?: Topic) {
    watchers.get(dir)?.close();
    watchers.delete(dir);
    try {
      if (!dir) mkdirSync(home, { recursive: true });
      const watcher = watch(join(home, dir), (_, file) => {
        if (topic) {
          if (!file || file.endsWith(topic === "chats" ? ".meta.json" : ".json")) boardChanged(topic);
        } else if (!file) {
          boardChanged("quota", "sessions", "plans", "chats", "conductor");
        } else {
          const child = dirs.get(file);
          if (child) {
            attach(file, child);
            boardChanged(child);
          } else if (/^(rate-limits.*|baton-policy|quota-hits)\.json$/.test(file)) {
            boardChanged("quota");
          } else if (file === "baton-core-sessions.json" || file === "baton-session-order.json") {
            boardChanged("sessions");
          }
        }
      });
      watcher.on("error", disconnect);
      watchers.set(dir, watcher);
    } catch (error) {
      // The parent watcher will attach again when a missing subdirectory appears.
      if (!dir || (error as NodeJS.ErrnoException).code !== "ENOENT") disconnect();
    }
  }
  attach("");
  for (const [dir, topic] of dirs) attach(dir, topic);
  return () => { for (const watcher of watchers.values()) watcher.close(); };
}

function observe(checkQuota: () => unknown) {
  const unwatch = watchFiles();
  let last: ReturnType<typeof sample> | undefined;
  let previewAt = 0;
  let previews = "";
  function scan() {
    try {
      const next = sample();
      if (!last || last.sessions !== next.sessions || (previews !== next.previews && Date.now() - previewAt >= PREVIEW_MS)) {
        if (last) boardChanged("sessions");
        previews = next.previews;
        previewAt = Date.now();
      }
      if (last && last.ids !== next.ids) boardChanged("quota");
      if (last && last.approvals !== next.approvals) boardChanged("approvals", "sessions");
      last = next;
    } catch (err) { console.error("board sample failed", err); }
  }
  scan();
  const timer = setInterval(scan, SAMPLE_MS);
  const ping = setInterval(() => send("event: ping\ndata: {}\n\n"), PING_MS);
  // Quota expiry, login status and automatic archiving can change with the clock alone.
  let quota = "";
  const clock = setInterval(() => {
    try {
      const next = JSON.stringify(checkQuota());
      if (next !== quota) boardChanged("quota");
      quota = next;
    } catch (err) { console.error("board clock failed", err); }
  }, CLOCK_MS);
  return () => { clearInterval(clock); clearInterval(timer); clearInterval(ping); unwatch(); };
}

export function boardStream(res: ServerResponse, checkQuota: () => unknown) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  clients.add(res);
  res.once("close", () => {
    clients.delete(res);
    if (clients.size) return;
    stop?.();
    stop = undefined;
    clearTimeout(flush);
    flush = undefined;
    pending.clear();
  });
  stop ??= observe(checkQuota);
  if (!res.destroyed) res.write(": connected\n\n");
}
