import { appendFileSync, closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import type { Agent } from "./agents.ts";
import { chatDir, readChatLog, type ChatEvent } from "./chat.ts";
import { listSources, makeAcc } from "./history/adapters.ts";
import { claudeProjectDir, defaultHome } from "./paths.ts";
import { agyTranscriptFile, parseAgyTurns } from "./transcript.ts";

export type Conversation = { agent: Agent; cwd: string; home: string | null; nativeId: string };

/** Never guess from the newest conversation in a shared worktree. */
export function nativeFile({agent, cwd, home, nativeId}: Conversation): string | undefined {
  const root = home ?? defaultHome(agent);
  switch (agent) {
    case "claude": return path.join(claudeProjectDir(cwd, root), nativeId + ".jsonl");
    case "copilot": return path.join(root, "session-state", nativeId, "events.jsonl");
    case "antigravity": return agyTranscriptFile(nativeId, home);
    case "codex": {
      const sources = listSources({codex:[root], claude:[], copilot:[], antigravity:[], gemini:[], baton:[]});
      return sources.find(s => s.file.endsWith("-"+nativeId+".jsonl"))?.file;
    }
  }
}

export function transcriptOffset(conversation: Conversation): number {
  const file = nativeFile(conversation);
  return file ? statSync(file, { throwIfNoEntry: false })?.size ?? 0 : 0;
}

/** Only consume the appended bytes. Rollouts can be hundreds of MB, mostly
 * tool output. Keep only visible messages and explicit end-of-turn evidence. */
function* appendedLines(file: string, offset: number) {
  const fd = openSync(file, "r");
  try {
    let rest = "";
    const decoder = new TextDecoder();
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, offset);
      if (!n) break;
      offset += n;
      const lines = (rest + decoder.decode(buf.subarray(0,n), {stream:true})).split("\n");
      rest = lines.pop()!;
      yield* lines;
    }
    if (rest) yield rest + decoder.decode();
  } finally { closeSync(fd); }
}

export function terminalEvents(agent: Agent, lines: Iterable<string>): ChatEvent[] {
  const events: ChatEvent[] = [];
  const acc = makeAcc(agent);
  let open = false, complete = false, result = "";
  function finish() {
    if (open) events.push({t:"turn_end", ok:complete && !!result, result, costUsd:null});
  }
  function message(user: boolean, text: string) {
    if (user) {
      finish();
      open = true;
      complete = false;
      result = "";
      events.push({t:"user", text});
    } else if (open) {
      result = text;
      events.push({t:"text", text});
    }
  }
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || typeof m !== "object") continue;
    if (agent === "antigravity") {
      for (const turn of parseAgyTurns([line])) for (const row of turn.rows) {
        if (row.kind === "user" || row.kind === "assistant") message(row.kind === "user", row.text);
      }
      if (m.type === "PLANNER_RESPONSE") complete = !m.tool_calls?.length && typeof m.content === "string" && !!m.content.trim();
      continue;
    }
    if (acc.want(line)) {
      acc.feed(m);
      for (const turn of acc.turns) if (turn.role !== "tool") message(turn.role === "user", turn.text);
      acc.turns.length = 0;
    }
    if (agent === "claude" && m.type === "assistant" && !m.isSidechain && !m.isMeta) complete = m.message?.stop_reason === "end_turn";
    if (agent === "codex" && m.type === "event_msg") {
      if (m.payload?.type === "task_complete") complete = true;
      if (m.payload?.type === "turn_aborted") complete = false;
    }
    if (agent === "copilot") {
      if (m.type === "assistant.turn_start" || m.type === "tool.execution_start") { result = ""; complete = false; }
      if (m.type === "assistant.turn_end") complete = true;
    }
  }
  finish();
  return events;
}

/** The source marker makes replay idempotent if core stops between the log
 * append and clearing the cursor. The driver is re-created from this log. */
export function importTerminal(id: string, terminal: string, conversation: Conversation, offset: number) {
  const file = nativeFile(conversation);
  if (!file || !statSync(file, {throwIfNoEntry:false})) return;
  const events = terminalEvents(conversation.agent, appendedLines(file, offset));
  if (!events.length) return;
  const log = readChatLog(id);
  const imported = log.filter(e => "sourceTerminal" in e && e.sourceTerminal === terminal).length;
  let seq = log.at(-1)?.seq ?? 0;
  const rows = events.slice(imported).map(e => JSON.stringify({...e, seq:++seq, at:Date.now(), sourceTerminal:terminal}));
  if (rows.length) appendFileSync(path.join(chatDir(), id+".jsonl"), rows.join("\n")+"\n");
}
