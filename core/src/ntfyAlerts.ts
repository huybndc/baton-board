import { createHash } from "node:crypto";
import type { Agent } from "./agents.ts";
import type { BlockCode } from "./policy.ts";
import type { ChoiceBox } from "./prompt.ts";
import { cleanLines } from "./screen.ts";
import type { Row } from "./sessions.ts";

// Huy's reminder window in minutes. Invalid input uses the default.
export function digestInterval(raw = process.env.BATON_NTFY_DIGEST_MIN): number {
  const minutes = Number(raw);
  return (Number.isInteger(minutes) && minutes >= 60 && minutes <= 120 ? minutes : 90) * 60_000;
}

type Group = "approval" | "question" | "report" | "quota" | "error";
export interface Alert {
  group: Group;
  key: string;
  path: string;
  shortId?: string;
  passed?: boolean;
  supervised?: boolean;
  agent?: Agent;
}

// Never let session titles, commands, transcripts, plan text or account names
// become message text, action URLs or persisted deduplication keys.
export function sessionAlert(group: Exclude<Group, "quota">, id: string, dialog: boolean, identity: unknown): Alert {
  const key = createHash("sha256").update(JSON.stringify([group, id, identity])).digest("hex");
  const tab = group === "question" ? "chat" : "terminal";
  const path = dialog ? `/chat/${encodeURIComponent(id)}` : `/session/${encodeURIComponent(id)}?tab=${tab}`;
  const shortId = /^[a-f0-9-]{36}$/i.test(id) ? id.slice(0, 8) : key.slice(0, 8);
  return { group, key, path, shortId };
}

export function allQuotaBlocked(codes: readonly (BlockCode | null)[]): boolean {
  return codes.length > 0 && codes.every(c => c === "quota-hit" || c === "over-threshold" || c === "over-threshold-stale");
}

type Terminal = Pick<Row, "id" | "live" | "attention" | "archived" | "ended" | "tail" | "handedOffTo">;
export function terminalAlert(row: Terminal, box: ChoiceBox | null, started: number): Alert | null {
  if (row.archived || row.handedOffTo) return null;
  const exit = row.ended;
  if (!row.live) {
    if (exit?.cause !== "agent-exited" || !exit.exitStatus || (exit.at_ms ?? exit.detectedAt_ms) < started) return null;
    return sessionAlert("error", row.id, false, null);
  }
  if (row.attention === "error") return sessionAlert("error", row.id, false, null);
  if (row.attention === "quota") return null;
  // Unboxed permission prompts may have a live status line above the command.
  const prompt = box?.question ?? cleanLines(row.tail.join("\n"))
    .filter(line => !/^\d\d:\d\d:\d\d$/.test(line))
    .join("\n").replace(/[❯›▸►]\s*/gu, "");
  if (/select (a )?model|choose (a )?model|switch model|model selection|select effort|reasoning effort|trust (the files in )?this folder/i.test(prompt)) return null;
  const command = /do you want to (proceed|make this edit|create|run|allow)|would you like to run|allow (once|always)|waiting for (your )?approval|approve this|bash command|cho phép chạy/i.test(prompt);
  if (box && box.options.length >= 2 && !command && (box.header || box.otherIndex !== null || prompt.includes("?"))) {
    return sessionAlert("question", row.id, false, [box.header, prompt, box.options]);
  }
  if (!command && (row.attention !== "approval" || /enter to confirm/i.test(prompt) && !/\$ |allow|approve|permission/i.test(prompt))) return null;
  return sessionAlert("approval", row.id, false, [prompt, box?.options]);
}

export interface PushState {
  active: Record<string, number>;
}

function summary(a: Alert): string {
  if (a.group === "quota") return `${a.agent} - Hết hạn mức`;
  const label = {
    question: "Chờ bạn trả lời",
    approval: "Chờ bạn duyệt lệnh",
    error: "Phiên bị lỗi",
    report: a.passed ? "Nghiệm thu đã đạt" : "Báo cáo cần sửa",
  }[a.group];
  return `${a.shortId} - ${label}`;
}

// Keep the body under 4 KiB, reserving room for the overflow line.
const LIST_BYTES = 4000;
function digestBody(pending: Alert[]) {
  const lines: string[] = [];
  let bytes = 0;
  for (const a of pending) {
    const line = summary(a);
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > LIST_BYTES) break;
    lines.push(line);
  }
  if (lines.length < pending.length) lines.push(`Còn ${pending.length - lines.length} việc khác`);
  return lines.join("\n");
}

// Rebuild from live requests. The oldest remaining item opens the window.
// Once sent, every item in the digest starts its next interval together.
export function batchAlerts(previous: PushState, alerts: Alert[], now: number, interval = digestInterval()) {
  const state: PushState = { active: {} };
  const pending: Alert[] = [];
  let oldest = now;
  for (const a of alerts) {
    if (a.supervised || Object.hasOwn(state.active, a.key)) continue;
    const since = previous.active[a.key] ?? now;
    state.active[a.key] = since;
    oldest = Math.min(oldest, since);
    pending.push(a);
  }
  const messages: { title: string; message: string; path?: string; priority: 3 }[] = [];
  if (pending.length && now - oldest >= interval) {
    for (const a of pending) state.active[a.key] = now;
    messages.push({
      title: `Baton - Còn ${pending.length} việc chờ bạn`,
      message: digestBody(pending),
      path: pending.length === 1 ? pending[0].path : undefined,
      priority: 3,
    });
  }
  return { state, messages };
}
