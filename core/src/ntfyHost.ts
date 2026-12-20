import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTS } from "./agents.ts";
import { readChatLog, type ChatState, type Stamped } from "./chat.ts";
import { activeDialogTurns, dialogWorking, pendingPermissions, readChatMeta } from "./chatRoutes.ts";
import { publishNtfy, readNtfyConfig } from "./ntfy.ts";
import { allQuotaBlocked, batchAlerts, sessionAlert, terminalAlert, type Alert, type PushState } from "./ntfyAlerts.ts";
import { batonHome } from "./paths.ts";
import { listPlans } from "./plans.ts";
import { pickLogin, type Policy } from "./policy.ts";
import { parseReplyChoice } from "./prompt.ts";
import { MAX_LEVEL, type Row } from "./sessions.ts";
import type { Board } from "./conductor.ts";
import type { Mailbox } from "./mailbox.ts";
import { capture } from "./tmux.ts";

export function dialogAlerts(id: string, state: ChatState, log: Stamped[], started: number): Alert[] {
  if (state === "waiting") {
    return [...pendingPermissions(log).values()].map(e =>
      sessionAlert(/^(AskUserQuestion|request_user_input)$/i.test(e.tool) ? "question" : "approval", id, true, [e.reqId, e.seq]));
  }
  const end = log.findLast(e => e.t === "user" || e.t === "turn_end" || e.t === "error");
  if (!end || "sourceTerminal" in end || end.at < started || state === "working") return [];
  if (end.t === "error" || (end.t === "turn_end" && !end.ok)) return [sessionAlert("error", id, true, end.seq)];
  return [];
}

type Snapshot = {
  rows: Row[];
  policy: Policy;
  mailbox?: Mailbox;
  boards?: Pick<Board, "head" | "state">[];
};
type Owner = Pick<Row, "role" | "level" | "openedBy">;

// Follow the actual signature, stopping at an independent head. Re-evaluate
// each scan so an unanswered question surfaces if supervision disappears.
function watching(snapshot: Snapshot, id: string, now: number, depth = 1): boolean {
  const { rows, policy, mailbox } = snapshot;
  const row = rows.find(r => r.id === id);
  const chat = !row && /^[a-f0-9-]{36}$/i.test(id) ? readChatMeta(id) : null;
  if (!row && !chat) {
    const external = mailbox?.summary(id, now);
    return !!external && !external.retired && !external.handedOffTo && external.presence !== "offline";
  }
  if (row && row.live && !row.archived && !row.handedOffTo && !row.attention && !row.interactiveMenu &&
      row.status !== "co-the-treo" && (row.state === "working" || row.activity?.kind === "background")) return true;
  if (chat && !chat.closed && !chat.handedOffTo && dialogWorking(id, policy.stallMs)) return true;
  const parent = opener(row ?? chat);
  return !!parent && depth < MAX_LEVEL - 1 && watching(snapshot, parent, now, depth + 1);
}

function opener(owner: Owner | null) {
  return owner?.role === "head" || owner?.level === 1 ? undefined : owner?.openedBy?.sessionId;
}

function currentAlerts(snapshot: Snapshot, started: number, now: number) {
  const { rows, policy } = snapshot;
  const alerts: Alert[] = [];
  function add(alert: Alert, owner: Owner) {
    const parent = opener(owner);
    if (alert.group === "question" && parent && watching(snapshot, parent, now)) alert.supervised = true;
    alerts.push(alert);
  }
  for (const row of rows) {
    if (row.live && !row.attention && !row.interactiveMenu) continue;
    const box = row.prompt ?? (row.interactiveMenu ? parseReplyChoice(capture(row.id, { ansi: true }) ?? "") : null);
    const alert = terminalAlert(row, box, started);
    if (alert) add(alert, row);
  }
  const quotaChats = new Map<string, string>();
  for (const { id, state, log, meta } of activeDialogTurns()) {
    if (meta.quotaAt) quotaChats.set(meta.agent ?? "claude", id);
    else for (const alert of dialogAlerts(id, state, log, started)) add(alert, meta);
  }
  for (const plan of listPlans()) {
    if (!("plan" in plan)) continue;
    const chat = readChatMeta(plan.id);
    const owner = chat ?? rows.find(r => r.id === plan.id && r.live && !r.archived);
    if (!owner || chat?.closed || owner.handedOffTo) continue;
    for (const d of plan.plan.decisions) {
      if (d.answer === null) add(sessionAlert("question", plan.id, !!chat, [d.id, d.question, d.suggest]), owner);
    }
  }
  for (const agent of AGENTS) {
    const pick = pickLogin(agent, null, policy, new Date(now));
    if (pick.ok || !allQuotaBlocked((pick.skips ?? []).map(s => s.code))) continue;
    const stopped = rows.find(r => r.live && !r.handedOffTo && r.agent === agent && r.attention === "quota");
    const chat = quotaChats.get(agent);
    const path = stopped ? `/session/${encodeURIComponent(stopped.id)}?tab=terminal` : chat ? `/chat/${encodeURIComponent(chat)}` : "/settings";
    alerts.push({ group: "quota", agent, key: "quota:" + agent, path });
  }
  return alerts;
}

// One watcher per core, independent of SSE subscriptions. Persist hashes and
// timestamps before network I/O so a slow response or restart cannot replay a batch.
export function createPhone(fetchImpl: typeof fetch = fetch, started = Date.now()) {
  const file = join(batonHome(), "ntfy-state.json");
  let state: PushState = { active: {} };
  const reports = new Map<string, { passed: boolean; at: number }>();
  let saved = "";
  try {
    saved = readFileSync(file, "utf8");
    const { active, pending, version } = JSON.parse(saved);
    // The old per-group sender used "sent" markers and minute-long timers.
    if (version === 2 && active) state = { active };
    for (const [id, result] of pending ?? []) reports.set(id, result);
  } catch { /* First run or unreadable state. */ }

  function persist(next: PushState) {
    const json = JSON.stringify({ version: 2, ...next, pending: [...reports] });
    if (json === saved) return;
    writeFileSync(file + ".tmp", json, { mode: 0o600 });
    renameSync(file + ".tmp", file);
    saved = json;
    state = next;
  }

  return {
    onReport(head: string, passed: boolean) {
      if (!readNtfyConfig().ntfyTopic || !/^[a-f0-9-]{36}$/i.test(head)) return;
      reports.set(head, { passed, at: Date.now() });
      // An unavailable disk must not hold up the conductor's own decision.
      try { persist(state); } catch { console.warn("Baton - Không lưu được thông báo nghiệm thu"); }
    },
    async scan(snapshot: Snapshot, now = Date.now()) {
      const cfg = readNtfyConfig();
      if (!cfg.ntfyTopic) {
        if (reports.size || Object.keys(state.active).length) { reports.clear(); persist({ active: {} }); }
        return;
      }
      const alerts = currentAlerts(snapshot, started, now);
      for (const [head, { passed, at }] of reports) {
        const chat = readChatMeta(head);
        const row = snapshot.rows.find(r => r.id === head && r.live && !r.archived);
        const owner = chat ?? row;
        // Decisions, skipped reports and new rounds invalidate the queued result.
        const board = snapshot.boards?.find(b => b.head === head);
        const pending = !snapshot.boards || board?.state === (passed ? "accepted" : "ready");
        // A failed board is itself awaiting a decision. A successful fallback
        // matters only while the head still needs attention.
        const waiting = chat
          ? alerts.some(a => a.path === "/chat/" + head)
          : row?.state === "waiting" || row?.attention === "error";
        // Internal deliveries also appear as user turns. For a ready board
        // the decision, not a turn in the head's chat, clears the reminder.
        const replied = passed && chat && readChatLog(head).some(e => e.t === "user" && e.at > at);
        if (owner && !chat?.closed && !owner.handedOffTo && pending && !replied &&
            (owner.role === "head" || (owner.level === 1 && owner.role !== "review")) &&
            (!passed || (waiting && !watching(snapshot, head, now)))) {
          alerts.push({ ...sessionAlert("report", head, !!chat, [passed, at]), passed });
        } else reports.delete(head);
      }
      const next = batchAlerts(state, alerts, now);
      persist(next.state);
      const [digest] = next.messages;
      if (!digest) return;
      const result = await publishNtfy(fetchImpl, cfg, digest.title, digest.message, digest.priority, digest.path);
      if (!result.ok) console.warn("Baton - Không gửi được thông báo ntfy");
    },
  };
}
