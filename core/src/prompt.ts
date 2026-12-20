// What the screen says beyond "busy or waiting": the choice box an agent is asking, word for word,
// and what a turn is doing right now. A pending question is not in the transcript yet, so the screen
// is the only place that has it. Anything doubtful returns null and the UI shows the terminal.
import { stripAnsi, type ScreenStatus } from "./screen.ts";

export interface ChoiceOption {
  label: string;
  description: string;
  recommended: boolean;
}

export interface ChoiceBox {
  header: string | null;
  question: string;
  /** What the agent said right above the box. */
  said: string | null;
  options: ChoiceOption[];
  /** Where the CLI cursor is now. */
  selected: number;
  /** The "Type something." entry: moving there opens a text field. */
  otherIndex: number | null;
  /** The "Chat about this" entry. */
  chatIndex: number | null;
}

export type ActivityKind = "command" | "thinking" | "working" | "waiting" | "background" | "done" | "error";

export interface Activity {
  kind: ActivityKind;
  detail: string | null;
  elapsedSec: number | null;
  tokens: string | null;
  /** The clock time the CLI printed when the turn ended. */
  doneAt: string | null;
  /** Shells or tasks still running after the turn ended. */
  background: number;
}

/** Screen lines without colours, and without a side pane drawn to the right of the conversation. */
function paneLines(raw: string): string[] {
  const lines = stripAnsi(raw).split("\n");
  const edge = sidePaneColumn(lines);
  return lines.map((l) => (edge !== null && /[│┃║]/u.test(l[edge] ?? "") ? l.slice(0, edge) : l).replace(/\s{3,}[│┃║].*$/u, "").trimEnd());
}

/** A side pane's border runs down most of the screen at one column; a table in a message does not.
 *  Text may run right up to it, so spacing alone does not find it. */
function sidePaneColumn(lines: string[]): number | null {
  const filled = lines.filter((l) => l.trim() !== "");
  const seen = new Map<number, number>();
  for (const l of filled) {
    for (const m of l.matchAll(/[│┃║]/gu)) if (m.index >= 60) seen.set(m.index, (seen.get(m.index) ?? 0) + 1);
  }
  const [column, count] = [...seen].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  return count >= 8 && count >= filled.length / 2 ? column : null;
}

const RULE_RE = /^\s*[─━]{10,}/u;
const OPTION_RE = /^(\s*)(?:([❯›▸►])\s*)?([1-9])[.)]\s+(\S.*)$/u;
const HINT_RE = /esc to (cancel|go back|exit|reject)|enter to (select|confirm|submit)|↑\s*\/\s*↓|to navigate|tab to amend|ctrl\+e to explain/i;
const HEADER_RE = /^\s*[☐☒□■]\s+(\S.*)$/u;
const TABS_RE = /[☐☒✔].*[☐☒✔]|✔\s*Submit/u;
const CHECKBOX_RE = /^\[[ x✓✔]?\]/iu;
const SAID_RE = /^\s{0,2}[●⏺]\s+(\S.*)$/u;
const TOOL_RE = /^(?:Bash|Read|Edit|Write|Update|Search|Glob|Grep|Task|Agent|Web\w*|Fetch|Ran|Checked|Explored|Edited)\b.*(?:\(|\d)/;

const indentOf = (l: string): number => l.length - l.trimStart().length;

function joinParagraphs(lines: string[]): string {
  return lines
    .map((l) => l.trim())
    .join("\n")
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

/** A boxed question wraps its sentences ("│ " prefix); other dialogs show commands line by line. */
function questionText(lines: string[]): string {
  const body = [...lines];
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body[body.length - 1].trim()) body.pop();
  if (!body.length) return "";
  const filled = body.filter((l) => l.trim());
  if (filled.every((l) => /^\s*[│┃|]/u.test(l))) return joinParagraphs(body.map((l) => l.replace(/^\s*[│┃|] ?/u, "")));
  const indent = Math.min(...filled.map(indentOf));
  return body.map((l) => l.slice(indent)).join("\n");
}

function saidAbove(lines: string[], ruleIndex: number): string | null {
  for (let i = ruleIndex - 1; i >= Math.max(0, ruleIndex - 24); i--) {
    if (RULE_RE.test(lines[i])) return null;
    const m = SAID_RE.exec(lines[i]);
    if (!m) continue;
    if (TOOL_RE.test(m[1])) return null;
    const block = [m[1]];
    for (let j = i + 1; j < ruleIndex; j++) {
      const l = lines[j];
      if (l.trim() && indentOf(l) < 2) break;
      if (/^\s{2}(?:Read|Ran|Edited|Searched|Wrote|Made|Listed) \d/.test(l)) break;
      block.push(l);
    }
    return joinParagraphs(block) || null;
  }
  return null;
}

/** Some CLIs show a command and a single, explicit confirmation instruction. */
export function parseTerminalChoice(raw: string): ChoiceBox | null {
  const menu = parseChoiceBox(raw);
  if (menu) return menu;
  const lines = paneLines(raw).join("\n").trimEnd().split("\n");
  if (/^\? .+\?$/.test(lines[0]?.trim() ?? "") && /^Use ↑\/↓ and Enter to confirm$/i.test(lines.at(-1)?.trim() ?? "")) {
    return parseChoiceBox("──────────\n" + lines.join("\n"));
  }
  const instruction = lines.at(-1)?.trim();
  const command = lines.at(-2)?.trim();
  if (!command?.match(/^\$ \S/) || !instruction?.match(/^Waiting for your approval\. Enter to confirm\.$/i)) return null;
  return { header: null, said: null, question: `${command}\n${instruction}`, selected: 0,
    options: [{ label: "Enter to confirm", description: "", recommended: false }], otherIndex: null, chatIndex: null };
}

// Stricter than the page: "●", "*" and ">" also start answers, bullets, quotes and drafts.
const MENU_CURSOR_RE = /^[❯›▸►]/u;
const MENU_OPTION_RE = /^\s*(?:([❯›▸►])\s*)?([1-9])[.)]\s+(.+)$/u;
const MENU_CONTEXT_RE =
  /do you want to (proceed|make this edit|create|run|allow)|trust (the files in )?this folder|Yes, I trust this folder|allow (once|always)|allow for this session|waiting for (your )?approval|Enter to (confirm|select)|Approve this|select (a )?model|choose (a )?model|switch model|select effort|reasoning effort|esc to (cancel|go back)|chạy lệnh|cho phép|duyệt|\(y\/n\)|\[Y\/n\]|\[y\/N\]/i;
const MENU_FRAME_RE = /^[\s\u2500-\u259f\-=|]*$/u;
const MENU_HINT_RE =
  /esc to (cancel|go back|exit|reject)|enter to (confirm|select|submit|continue)|↑\s*\/\s*↓|arrow keys|to navigate|tab to amend|ctrl\+e to explain|ctrl[-+]g to edit|shift\+tab to approve/i;

const unwrapBorders = (l: string): string => l.replace(/^\s*[│┃|]\s?/u, "").replace(/\s?[│┃|]\s*$/u, "");

/** Only wrapped option text, frames and key hints may follow a live menu. */
function menuAtBottom(lines: string[], last: number): boolean {
  const indent = lines[last].search(/\S/);
  let wrapping = true;
  for (let i = last + 1; i < lines.length; i++) {
    if (MENU_FRAME_RE.test(lines[i]) || MENU_HINT_RE.test(lines[i])) { wrapping = false; continue; }
    if (wrapping && lines[i].search(/\S/) > indent) continue;
    return false;
  }
  return true;
}

/** Everything captured above the options, so the whole command is part of the question. A line drawn
 *  inside a command looks like a box edge, so there is no stop: refusing too much is the safe side. */
function menuQuestion(lines: string[], first: number): string | null {
  const body = lines.slice(0, first).map(l => l.trim());
  return body.some(l => TABS_RE.test(l)) ? null : body.join("\n").trim();
}

const menuBox = (question: string | null, labels: string[], selected: number): ChoiceBox | null =>
  question === null || labels.some(l => CHECKBOX_RE.test(l)) ? null : {
    header: null, said: null, question, selected, otherIndex: null, chatIndex: null,
    options: labels.map(label => ({ label, description: "", recommended: false })),
  };

/** The other menus the terminal page draws buttons for (approvalMenu.ts), read the same way,
 *  so a click can be checked against a fresh capture. Needs a visible cursor. */
function parseCursorMenu(raw: string): ChoiceBox | null {
  const all = paneLines(raw);
  while (all.length && !all[all.length - 1].trim()) all.pop();
  const from = Math.max(0, all.length - 30);
  const lines = all.map(unwrapBorders);

  const found: { line: number; num: number; cursor: boolean; label: string }[] = [];
  for (let i = from; i < lines.length; i++) {
    const m = MENU_OPTION_RE.exec(lines[i]);
    if (m) found.push({ line: i, num: Number(m[2]), cursor: Boolean(m[1]), label: m[3].trim() });
  }
  let best: typeof found | null = null;
  for (let i = 0; i < found.length; i++) {
    if (found[i].num !== 1) continue;
    const group = [found[i]];
    for (let j = i + 1; j < found.length; j++) {
      const prev = group[group.length - 1];
      if (found[j].num === prev.num + 1 && found[j].line - prev.line <= 4) group.push(found[j]);
      else if (found[j].num === 1) break;
    }
    if (group.length >= 2 && group.filter(o => o.cursor).length === 1 && menuAtBottom(lines, group[group.length - 1].line)) best = group;
  }
  if (best) return menuBox(menuQuestion(all, best[0].line), best.map(o => o.label), best.findIndex(o => o.cursor));

  if (!MENU_CONTEXT_RE.test(all.slice(from).join("\n"))) return null;
  let cursor = -1;
  for (let i = lines.length - 1; i >= from; i--) {
    const t = lines[i].trimStart();
    if (MENU_CURSOR_RE.test(t) && t.length > 2) { cursor = i; break; }
  }
  if (cursor < 0) return null;
  const base = lines[cursor].search(/\S/);
  const sibling = (i: number): string | null => {
    const t = lines[i].trim();
    if (!t || /^[─━\-=╭╮╰╯┌┐└┘]+$/u.test(t) || /esc to|enter to confirm|↑\/↓|arrow keys/i.test(t)) return null;
    if (Math.abs(lines[i].search(/\S/) - base) > 3) return null;
    return t.replace(/^[❯›▸►]\s*/u, "").trim();
  };
  let top = cursor;
  while (top > from) {
    const l = sibling(top - 1);
    if (!l || l.endsWith(":") || l.endsWith("?") || MENU_CONTEXT_RE.test(l)) break;
    top--;
  }
  let bottom = cursor;
  while (bottom + 1 < lines.length && sibling(bottom + 1)) bottom++;
  const count = bottom - top + 1;
  if (count < 2 || count > 6 || !menuAtBottom(lines, bottom)) return null;
  const labels: string[] = [];
  let selected = -1;
  for (let i = top; i <= bottom; i++) {
    const l = sibling(i);
    if (!l) continue;
    if (i === cursor) selected = labels.length;
    labels.push(l);
  }
  return labels.length >= 2 && selected >= 0 ? menuBox(menuQuestion(all, top), labels, selected) : null;
}

/** What a reply may be sent into: the parsed question, or another menu the page shows buttons for. */
export function parseReplyChoice(raw: string): ChoiceBox | null {
  return parseTerminalChoice(raw) ?? parseCursorMenu(raw);
}

export function parseChoiceBox(raw: string): ChoiceBox | null {
  const lines = paneLines(raw);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const from = Math.max(0, lines.length - 60);

  // The last "1." that starts a run 1, 2, … with exactly one cursor.
  for (let start = lines.length - 1; start >= from; start--) {
    const first = OPTION_RE.exec(lines[start]);
    if (!first || first[3] !== "1") continue;
    const found: { line: number; cursor: boolean; text: string; description: string[] }[] = [];
    let ok = true;
    for (let i = start; i < lines.length; i++) {
      const l = lines[i];
      const m = OPTION_RE.exec(l);
      if (m && Number(m[3]) === found.length + 1) {
        found.push({ line: i, cursor: Boolean(m[2]), text: m[4].trim(), description: [] });
      } else if (!l.trim() || RULE_RE.test(l) || HINT_RE.test(l)) {
        continue;
      } else if (found.length && indentOf(l) >= 4) {
        found[found.length - 1].description.push(l.trim());
      } else {
        // Prose or an input prompt under the list: old output, not a waiting dialog.
        ok = false;
        break;
      }
    }
    const cursors = found.filter((o) => o.cursor);
    if (!ok || found.length < 2 || cursors.length !== 1) return null;
    if (found.some((o) => CHECKBOX_RE.test(o.text))) return null;

    let rule = -1;
    for (let i = start - 1; i >= from; i--) {
      if (RULE_RE.test(lines[i])) {
        rule = i;
        break;
      }
    }
    // The top of the box scrolled away: showing half a question is worse than showing the screen.
    if (rule < 0) return null;
    let header: string | null = null;
    const body: string[] = [];
    for (const l of lines.slice(rule + 1, start)) {
      if (TABS_RE.test(l)) return null;
      const heading: RegExpExecArray | null = header === null && !body.some((x) => x.trim()) ? HEADER_RE.exec(l) : null;
      if (heading) header = heading[1].trim();
      else body.push(l);
    }
    const question = questionText(body);
    if (!question) return null;

    const options = found.map((o) => ({
      label: o.text.replace(/\s*\(Recommended\)\s*$/i, ""),
      description: o.description.join(" "),
      recommended: /\(Recommended\)\s*$/i.test(o.text),
    }));
    const indexOfLabel = (re: RegExp): number | null => {
      const i = options.findIndex((o) => re.test(o.label));
      return i < 0 ? null : i;
    };
    return {
      header,
      question,
      said: saidAbove(lines, rule),
      options,
      selected: found.indexOf(cursors[0]),
      otherIndex: indexOfLabel(/^Type something\.?$/i),
      chatIndex: indexOfLabel(/^Chat about this$/i),
    };
  }
  return null;
}

const SPIN = "[✻✽✶✳✢✦∗*\u00b7]";
const ENDED_RE = new RegExp(`^\\s*${SPIN}\\s+\\S+ for ((?:\\d+h )?(?:\\d+m )?\\d+s)(?:\\s\u00b7\\sdone (\\d{1,2}:\\d{2}(?:\\s?[AP]M)?))?(?:\\s\u00b7\\s(\\d+ [a-z ]+?(?:, \\d+ [a-z ]+?)*) still running)?`, "u");
const LIVE_RE = new RegExp(`^\\s*${SPIN}\\s+(\\S[^(]*?)…(?:\\s*\\((.*)\\))?\\s*$`, "u");
const AGY_RE = /^\s*[⠁-⣿]\s+(.*)$/u;
const DURATION_RE = /^(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/;

function seconds(text: string): number | null {
  const m = DURATION_RE.exec(text.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** The command a running tool block shows above the spinner. */
function runningCommand(lines: string[], spinner: number): string | null {
  for (let i = spinner - 1; i >= Math.max(0, spinner - 14); i--) {
    const l = lines[i];
    const shell = /^\s*⎿\s+\$\s+(.*)$/u.exec(l);
    if (shell) {
      // The title may end in the step's own timer: "Running tests - 49s".
      const title = (lines[i - 1]?.trim() ?? "").replace(/\s\u00b7\s(?:\d+[hm]\s*)*\d+s$/, "");
      return title && !/^[●⏺⎿$]/u.test(title) ? title : shell[1].trim();
    }
    const call = /^\s*[●⏺]\s+(\w+\(.*)$/u.exec(l);
    if (call) return lines.slice(i + 1, spinner).some((x) => /⎿\s+Running/u.test(x)) ? call[1] : null;
    // A finished message or the rule above it ends the current step.
    if (/^\s{0,2}[●⏺✻]/u.test(l) || RULE_RE.test(l)) return null;
  }
  return null;
}

export function parseActivity(raw: string, status: Pick<ScreenStatus, "attention" | "busy">): Activity {
  const empty: Activity = { kind: "done", detail: null, elapsedSec: null, tokens: null, doneAt: null, background: 0 };
  if (status.attention === "approval") return { ...empty, kind: "waiting" };
  if (status.attention === "error") return { ...empty, kind: "error" };
  const lines = paneLines(raw).filter((l) => l.trim() !== "");
  const from = Math.max(0, lines.length - 30);
  for (let i = lines.length - 1; i >= from; i--) {
    if (status.busy) {
      const live = LIVE_RE.exec(lines[i]);
      if (live) {
        const parts = (live[2] ?? "").split("\u00b7").map((p) => p.trim());
        const elapsedSec = parts.map(seconds).find((s) => s !== null) ?? null;
        const tokens = parts.map((p) => /^[↓↑]\s*([\d.,]+k?)\s*tokens?$/i.exec(p)?.[1]).find(Boolean) ?? null;
        const command = runningCommand(lines, i);
        const kind: ActivityKind = command ? "command" : parts.some((p) => /^thinking|^thought/i.test(p)) ? "thinking" : "working";
        return { ...empty, kind, detail: command, elapsedSec, tokens };
      }
      const agy = AGY_RE.exec(lines[i]);
      if (agy) {
        const timed = /^(.*?)\s+((?:\d+h\s*)?(?:\d+m\s*)?\d+s)$/.exec(agy[1].trim());
        return { ...empty, kind: "working", detail: (timed?.[1] ?? agy[1]).trim() || null, elapsedSec: timed ? seconds(timed[2]) : null };
      }
    } else {
      const ended = ENDED_RE.exec(lines[i]);
      if (ended) {
        const background = (ended[3]?.match(/\d+/g) ?? []).reduce((sum, n) => sum + Number(n), 0); // "1 shell, 1 monitor"
        return { ...empty, kind: background > 0 ? "background" : "done", elapsedSec: seconds(ended[1]), doneAt: ended[2] ?? null, background };
      }
    }
  }
  return status.busy ? { ...empty, kind: "working" } : empty;
}
