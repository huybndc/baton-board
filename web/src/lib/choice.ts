// An agent's pending choice box and what its turn is doing, as the core reads them off the screen.
// Pure: words for the page, and the one path that sends a choice, only into the question Huy saw.
import { parseReplyChoice, type ChoiceBox } from "../../../core/src/prompt.ts";
export type { ChoiceBox, ChoiceOption } from "../../../core/src/prompt.ts";

export type ActivityKind = "command" | "thinking" | "working" | "waiting" | "background" | "done" | "error";

export interface Activity {
  kind: ActivityKind;
  detail: string | null;
  elapsedSec: number | null;
  tokens: string | null;
  doneAt: string | null;
  background: number;
}

export interface ShownOption {
  index: number;
  label: string;
  description: string;
  other: boolean;
}

/** The choices as the page lists them. "Chat about this" is what the composer already does. */
export function shownOptions(box: ChoiceBox): ShownOption[] {
  return box.options.flatMap((o, index): ShownOption[] => {
    if (index === box.chatIndex) return [];
    if (index === box.otherIndex) return [{ index, label: "Gõ câu trả lời khác", description: "Mở ô nhập để viết câu trả lời của bạn.", other: true }];
    return [{ index, label: o.recommended ? `${o.label} (agent đề xuất)` : o.label, description: o.description, other: false }];
  });
}

/** Stable while only the cursor is moving. */
export function questionKey(box: ChoiceBox): string {
  return JSON.stringify([box.header, box.question, box.said, box.options, box.otherIndex, box.chatIndex]);
}

export function sameQuestion(a: ChoiceBox, b: ChoiceBox): boolean {
  return questionKey(a) === questionKey(b);
}

export type ChoiceReply =
  | { expectedChoice: ChoiceBox; optionIndex: number; text?: string }
  | { expectedChoice: ChoiceBox; cancel: true };

export async function sendChoice(deps: {
  readBox: () => Promise<ChoiceBox | null>;
  send: (body: ChoiceReply) => Promise<void>;
}, shown: ChoiceBox, index: number, text = ""): Promise<"sent" | "changed"> {
  const fresh = await deps.readBox();
  if (!fresh || !sameQuestion(shown, fresh) || !Number.isInteger(index) || !fresh.options[index]) return "changed";
  if (index === fresh.otherIndex && !text.trim()) return "changed";
  await deps.send({ expectedChoice: fresh, optionIndex: index, ...(index === fresh.otherIndex ? { text } : {}) });
  return "sent";
}

type ChoiceDeps = Parameters<typeof sendChoice>[0];

/** The page's menu, only when the core reads the same options off the same screen and so will accept a click. */
export function sendableMenu<M extends { options: { optionIndex: number; label: string }[] }>(raw: string, menu: M | null): M | null {
  const box = menu && parseReplyChoice(raw);
  if (!menu || !box || box.options.length !== menu.options.length) return null;
  return menu.options.every(o => {
    const b = box.options[o.optionIndex];
    return b && o.label === b.label + (b.recommended ? " (Recommended)" : "");
  }) ? menu : null;
}

/** The existing approval inbox passes a screen string back with its decision.
 * For a dialog carry only the request identity, never parse the command as a menu. */
export interface DialogApproval { reqId: string; seq: number; preview: string }
const dialogPrefix = "baton-dialog:";
export function dialogConfirmation({reqId,seq}: DialogApproval): string {
  return dialogPrefix + JSON.stringify([reqId,seq]);
}

export function dialogDecision(raw: string, allow: boolean) {
  if (!raw.startsWith(dialogPrefix)) return null;
  try {
    const [reqId,seq] = JSON.parse(raw.slice(dialogPrefix.length));
    if (typeof reqId === "string" && reqId && Number.isSafeInteger(seq) && seq > 0) return { reqId, seq, allow };
  } catch { /* stale or incomplete snapshot */ }
  return null;
}

/** Only collapse known permission prompts. Keep model pickers, trust and ordinary questions intact. */
export function permissionChoices(box: ChoiceBox) {
  if (box.otherIndex !== null || box.chatIndex !== null) return null;
  const labels = box.options.map(o => o.label.replace(/’/g, "'").replace(/\s*\((?:y|n|esc|p)\)$/i, "").trim());
  const deny = labels.findIndex(l => /^(?:deny|reject|cancel|no(?:, cancel|, (?:and )?tell (?:Codex|Claude|Copilot) what to do differently)?)$/i.test(l));
  if (deny < 0) return null;
  const session = labels.findIndex(l =>
    /^(?:yes,? (?:and )?)?(?:allow (?:for )?(?:this|the) session|don't ask again(?: for this command| (?:for|during|in) this session)?)$/i.test(l));
  const once = labels.findIndex(l => /^(?:yes|yes, proceed|(?:yes, )?allow once|allow)$/i.test(l));
  const confirmation = /(?:Bash command|Would you like to run the following command|Allow once\?)/i.test(box.question);
  if (session < 0 && !confirmation && !labels.some(l => /^(?:allow once|yes, allow once|yes, proceed|always allow|allow always)$/i.test(l))) return null;
  const allow = session >= 0 ? session : once;
  return allow < 0 ? null : { allow, deny };
}

/** A plain Enter or Esc is only offered for a single, explicit confirmation the core can check. */
export const canConfirm = (raw: string): boolean => dialogDecision(raw,false) !== null || parseReplyChoice(raw)?.options.length === 1;

/** Answers a button drawn from `raw`, the screen it was drawn from. A label that no longer matches,
 *  or a screen that is not a known question, sends nothing. Reject without an option is Esc, checked the same way. */
export async function sendScreenChoice(deps: ChoiceDeps, raw: string, index?: number, label?: string, confirm = false): Promise<"sent" | "changed"> {
  const box = parseReplyChoice(raw);
  if (!box) return "changed";
  if (index === undefined && !confirm) {
    const fresh = await deps.readBox();
    if (!fresh || !sameQuestion(box, fresh)) return "changed";
    await deps.send({ expectedChoice: fresh, cancel: true });
    return "sent";
  }
  if (index === undefined && box.options.length === 1) {
    index = 0;
    label = box.options[0].label;
  }
  const option = index === undefined ? null : box.options[index];
  if (!option || index === undefined || label !== option.label + (option.recommended ? " (Recommended)" : "")) return "changed";
  return sendChoice(deps, box, index);
}

export function durationText(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}p ${sec % 60}s`;
  return `${Math.floor(mins / 60)}g ${mins % 60}p`;
}

export interface ActivityView {
  tone: "run" | "ask" | "ok" | "bad";
  title: string;
  detail: string | null;
  right: string;
}

export const isRunning = (a: Activity | null | undefined): boolean => a?.kind === "command" || a?.kind === "thinking" || a?.kind === "working";

export function activityView(a: Activity, waitingHint = "Trả lời trong khung hỏi phía trên"): ActivityView {
  const live = [a.elapsedSec === null ? "" : durationText(a.elapsedSec), a.tokens ? `↓ ${a.tokens} token` : "", "Esc để dừng"].filter(Boolean).join(" - ");
  const ended = [a.doneAt ? `xong ${a.doneAt}` : "", a.elapsedSec === null ? "" : `chạy ${durationText(a.elapsedSec)}`].filter(Boolean).join(" - ");
  switch (a.kind) {
    case "command":
      return { tone: "run", title: "Đang chạy lệnh", detail: a.detail, right: live };
    case "thinking":
      return { tone: "run", title: "Đang suy nghĩ…", detail: null, right: live };
    case "working":
      return { tone: "run", title: "Đang làm việc…", detail: a.detail, right: live };
    case "waiting":
      return { tone: "ask", title: "Đang chờ bạn trả lời", detail: waitingHint, right: "" };
    case "background":
      return { tone: "run", title: `Xong lượt, còn ${a.background} lệnh nền đang chạy`, detail: null, right: ended };
    case "error":
      return { tone: "bad", title: "Phiên đang báo lỗi", detail: "Xem màn hình terminal", right: "" };
    default:
      return { tone: "ok", title: "Đã xong lượt", detail: "Phiên đang rảnh, chờ yêu cầu mới", right: ended };
  }
}

/** "…/Prompting.worktrees/ui-resources" reads "Prompting - nhánh ui-resources". */
export function projectLabel(cwd: string | null | undefined): string {
  const parts = (cwd ?? "").split("/").filter(Boolean);
  const leaf = parts.at(-1) ?? "";
  const parent = parts.at(-2) ?? "";
  return parent.endsWith(".worktrees") ? `${parent.slice(0, -".worktrees".length)} - nhánh ${leaf}` : leaf;
}

/** Where an agent's questions are: the end of its last message. */
export function lastParagraphs(text: string, count = 2, cap = 900): string {
  const end = text.trim().split(/\n\s*\n/).slice(-count).join("\n\n");
  return end.length > cap ? `…${end.slice(-cap)}` : end;
}
