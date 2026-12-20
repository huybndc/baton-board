import { providerLimit } from "./stall.ts";
// Reads a terminal screen the way a person glancing at it would: is a turn running, is it asking for
// approval, did it just fail. Heuristic and pure; only the bottom lines matter, where every CLI draws
// its live prompt. This replaces per-agent hooks, so no agent needs extra flags or prompt text.

export type Attention = "approval" | "quota" | "error" | null;

export interface ScreenStatus {
  attention: Attention;
  busy: boolean;
  /** True when the CLI is showing an interactive menu/picker (approval dialog, /model, /effort, slash list). */
  interactiveMenu: boolean;
  /** True when the CLI stopped on an interruption prompt (e.g. quota_guard Escape). */
  interrupted: boolean;
  /** Unix timestamp (sec) parsed from a CLI quota reset message, when present. */
  quotaResetsAt_sec: number | null;
  /** Last meaningful lines, CLI chrome (rules, mode footers, tips) removed. */
  tail: string[];
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
export const stripAnsi = (text: string): string => text.replace(ANSI_RE, "").replace(/\r/g, "");

const CHROME: RegExp[] = [
  /^[─━\-=_\s]+$/,
  /auto mode|shift\+tab to cycle|esc to (cancel|interrupt)|\? for shortcuts|ctrl\+o to expand|Tip: /i,
  /^[❯>]\s*$/,
  /\/effort|\u00b7 Gemini \d|Press up to edit queued|alt\+m to send/,
];

const APPROVAL: RegExp[] = [
  /do you want to (proceed|make this edit|create|run|allow)/i,
  /trust (the files in )?this folder|Yes, I trust this folder/i,
  /❯\s*1\.\s*yes/i,
  /\(y\/n\)|\[y\/N\]|\[Y\/n\]/,
  /allow (once|always)|allow for this session|waiting for (your )?approval|Enter to confirm|Approve this/i,
  // Claude's question box: its "Esc to cancel" footer would otherwise read as a turn in flight.
  /enter to select.*↑\/↓ to navigate.*esc to cancel/i,
];

const QUOTA: RegExp[] = [
  /individual quota reached|quota (limit )?(reached|exceeded|exhausted)|exceeded your (current )?quota|out of (extra )?usage|out of credits|you['’]?ve hit your limit|hit your (5-hour |weekly |usage )?limit|usage limit reached|rate.?limit(ed)?(\s+(reached|exceeded)|[.!:]\s*(please\s+)?try again)|(?<!(chưa|không|chẳng|chả)\s+)hết (quota|hạn mức)/i,
];

/** Text where an agent says it is out of quota (a print job's error, a session's screen). */
export const isQuotaText = (text: string): boolean => QUOTA.some((re) => re.test(text));

// What may stand before a CLI's own notice on its line: a mark, "Error:", "You've".
// Any marks or emoji (⚠️ carries U+FE0F) count, quotes do not: a quoted notice is being talked about.
const NOTICE_LEAD = /^[^\p{L}\p{N}"'“”‘’`]*((error|lỗi)\s*:?\s*)?((you['’]?ve|you have|you['’]?re|you are|bạn đã|đã)\s+)?/iu;

/** A print job's answer that is only a quota notice, not a verdict or a write-up that mentions one:
 *  short, no verdict, and a line that opens with the notice itself (not "When the CLI says …"). */
export const isQuotaAnswer = (text: string): boolean =>
  text.trim().length <= 400 &&
  !/"pass"\s*:/.test(text) &&
  text.split("\n").some((line) => {
    const rest = line.replace(NOTICE_LEAD, "");
    return QUOTA.some((re) => re.exec(rest)?.index === 0);
  });

/** Screen automation needs a CLI notice, not an answer discussing that notice.
 * Accept the known notice marks and suffixes; user prompts and assistant bullets
 * cannot introduce a reset or authorize automatic action. */
export function quotaNoticeLine(line: string): boolean {
  const body = line.trim().replace(/^(?:(?:⚠️?|■|⎿|✗|✘|×)\s*)?(?:(?:error|lỗi):\s*)?(?:(?:you['’]ve|you have|you['’]re|you are|bạn đã|đã)\s+)?/iu, "");
  if (providerLimit(body.replace(/^RESOURCE_EXHAUSTED \(code 429\):\s*/i, ""))) return true;
  if (/^rate[ -]?limit(?:ed)?[.!:]\s*(?:please\s+)?try again later[.!]?$/i.test(body)) return true;
  const match = QUOTA[0].exec(body);
  if (!match || match.index !== 0) return false;
  const suffix = body.slice(match[0].length).trim();
  return /^(?:for [\w.-]+)?[.!:\s\-\u00b7]*(?:(?:resets? (?:in (?:\d+\s*[dhms]\s*)+|(?:at )?\d{1,2}(?::\d{2})?\s*(?:am|pm)(?: \([\w/+-]+\))?)|(?:please )?try again later)[.!]?)?$/i.test(suffix);
}

const INTERRUPTED: RegExp[] = [
  /⎿\s*Interrupted\b|Interrupted\s*\u00b7\s*What should Claude do instead\?/i,
];

const ERROR: RegExp[] = [
  /API Error/i,
  /^[✗✘×]? ?(Error|ERROR|Fatal|FATAL)[:!]/,
  /RESOURCE_EXHAUSTED|ECONNREFUSED|Unhandled (promise )?rejection|Traceback \(most recent call last\)/,
];

/** Parses relative reset durations like `Resets in 1h51m0s` or `resets in 45m`. */
export function parseQuotaResetSec(text: string, now_ms = Date.now()): number | null {
  const m = text.match(/resets?\s+in\s+(?:(\d+)\s*d\s*)?(?:(\d+)\s*h\s*)?(?:(\d+)\s*m\s*)?(?:(\d+)\s*s)?/i);
  if (!m) {
    // These explicit fixed-offset zones have no DST ambiguity. Other clock-only
    // strings remain unknown rather than assuming the machine's timezone.
    const clock = /resets? (?:at )?(\d{1,2})(?::([0-5]\d))?\s*(am|pm) \((UTC|Asia\/Seoul)\)/i;
    const parts = text.match(clock);
    if (!parts || +parts[1]<1 || +parts[1]>12) return null;
    const offset=parts[4].toUpperCase()==="UTC" ? 0 : 9*3600;
    const hour=(+parts[1]%12)+(parts[3].toLowerCase()==="pm"?12:0);
    const now=Math.floor(now_ms/1000);
    const reset=Math.floor((now+offset)/86400)*86400-offset+hour*3600+Number(parts[2] ?? 0)*60;
    return reset>now ? reset : reset+86400;
  }
  const d = Number(m[1] ?? 0);
  const h = Number(m[2] ?? 0);
  const min = Number(m[3] ?? 0);
  const s = Number(m[4] ?? 0);
  const delta = d * 86400 + h * 3600 + min * 60 + s;
  return delta > 0 ? Math.floor(now_ms / 1000) + delta : null;
}

// A turn in flight: the cancel footer, a braille spinner (Antigravity), Claude's "… (12s - ↓ tokens"
// counter, or a background task the agent is waiting on ("● [03:11:26] node x.mjs running").
const BUSY = /esc to (cancel|interrupt)|^\s*[⠁-⣿]\s|\(\d+[ms]\s*\d*s?\s*\u00b7\s*[↓↑]|^\s*● \[\d\d:\d\d:\d\d\] .* running$/imu;
// Copilot draws its active status on the last line, below its otherwise empty input prompt.
const COPILOT_BUSY_FOOTER = /^\s*[◉◎●○⠁-⣿]\s+[^\n]+\s\u00b7.*\bctrl\+c interrupt\b/iu;

const isChrome = (line: string): boolean => CHROME.some((re) => re.test(line));

// Frames and live widgets around an agent's words: box borders, spinners, thinking counters.
// bin/watch.py filters the same way.
const FRAME: RegExp[] = [
  /^[\s\u2500-\u259f]+$/,
  /^\s*[╭╰┌└╔╚][─━═]/,
  /^\s*[✻✽✶✳✢⠁-⣿]\s/u,
  /^\s*[*\u00b7] \S+… \(/,
  /^\s*○ Thought for /,
];

/** The screen's text without CLI frames and chrome; indentation is kept. */
export function cleanLines(raw: string): string[] {
  return stripAnsi(raw)
    .split("\n")
    .map((l) => l.replace(/^(\s*)[│┃║] ?/, "$1").replace(/\s*[│┃║]\s*$/, "").trimEnd())
    .filter((l) => l.trim() !== "" && !FRAME.some((re) => re.test(l)) && !isChrome(l.trim()));
}

const INTERACTIVE_MENU: RegExp[] = [
  /select (a )?model|choose (a )?model|switch model|model selection|select effort|reasoning effort/i,
  /↑\s*\/\s*↓.*(navigate|select|move)|arrow keys.*navigate/i,
  /enter to (select|confirm).*esc to (cancel|go back|exit)|esc to (cancel|go back|exit).*enter to (select|confirm)/i,
];

const CURSOR_OPTION = /^\s*[│┃|]?\s*[❯›▸►]\s+\S/;
const MENU_FOOTER = /esc to (cancel|go back|exit)|enter to (select|confirm)|↑\s*\/\s*↓|arrow keys/i;

/** Return the live editor marker only when its current field is empty.
 * Both quota detection and input routing use the same rendering evidence. */
export function emptyInputMarker(screen:string):string|null {
  // Codex paints placeholder text dim. Require its own frame and footer too, so
  // an actual draft containing the same words cannot be mistaken for empty input.
  const rawLines=screen.trimEnd().split("\n").filter(l=>stripAnsi(l).trim());
  const bottom=rawLines.slice(-4).map(l=>stripAnsi(l).trim());
  if (bottom.length===4 && bottom[0]==="› Ask Codex to do anything" &&
      /\x1b\[2mAsk Codex to do anything/.test(rawLines.at(-4)!) &&
      /^─+$/.test(bottom[1]) && /^GPT-[\w.-]+ (?:low|medium|high|xhigh|max)\s/i.test(bottom[2]) &&
      /^← for agents . \? for shortcuts(?:\s+⚠.*)?$/u.test(bottom[3])) return "›";
  // Only an empty CLI input followed by known footers. A historical prompt above a
  // shell, a draft, or a selection is insufficient evidence to type.
  const lines=stripAnsi(screen).trimEnd().split("\n").map(s=>s.trim()).filter(Boolean);
  while (lines.length && /^(?:[─━]+|\? for shortcuts|[⏵▶> ]*(?:auto mode(?: on)?|accept edits on|bypass permissions on)\s*\(shift\+tab to cycle\))$/i.test(lines.at(-1)!)) lines.pop();
  const marker=lines.pop();
  if (!marker || !/^[❯›>]$/.test(marker)) return null;
  let sawNotice=false;
  for (const line of lines.reverse()) {
    if (/^[─━]+$/.test(line)) break;
    if (quotaNoticeLine(line)) sawNotice=true;
    if (/^[❯›>]/.test(line)) {
      // Same editor returned after answering a submitted command. A different
      // continuation glyph below a multiline draft does not open a fresh editor.
      return sawNotice && line[0]===marker ? marker : null;
    }
  }
  return marker;
}

export function classifyScreen(raw: string, now_ms = Date.now()): ScreenStatus {
  const lines = stripAnsi(raw)
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const recent = lines.slice(-25);
  const meaningful = recent.filter((l) => !isChrome(l));
  const tail = meaningful.slice(-6).map((l) => l.trim());
  const bottom8 = meaningful.slice(-8);
  // A bare continuation marker can follow multiple lines the user is still
  // composing. None of those lines is CLI output, even if it quotes a real notice.
  // Plain loops, not findLast/findLastIndex: web/ type-checks this file with an ES2022 lib.
  const lastIndex = (xs: string[], ok: (l: string) => boolean): number => {
    for (let i = xs.length - 1; i >= 0; i--) if (ok(xs[i])) return i;
    return -1;
  };
  const noticeAt = lastIndex(recent, quotaNoticeLine);
  const aboveNotice = recent.slice(0,noticeAt);
  const afterRule = aboveNotice.slice(lastIndex(aboveNotice, (l) => /^[─━]+$/.test(l.trim())) + 1);
  const inputAt = lastIndex(afterRule, (l) => /^\s*[❯›>]\s+\S/.test(l));
  const inputStart = inputAt >= 0 ? afterRule[inputAt].trim()[0] : undefined;
  const closedInput = !inputStart || emptyInputMarker(raw)===inputStart;
  const quotaLine = noticeAt>=0 && closedInput && bottom8.includes(recent[noticeAt]) ? recent[noticeAt] : undefined;
  let attention: Attention = null;
  if (APPROVAL.some((re) => re.test(recent.slice(-12).join("\n")))) attention = "approval";
  else if (quotaLine) attention = "quota";
  else if (bottom8.some((l) => ERROR.some((re) => re.test(l.trimStart())))) attention = "error";
  // 20 lines, not 6: both CLIs draw a step/todo list and queued messages under the live spinner, which
  // pushed it out of a short window and made the card flicker between working and idle.
  const busy = attention !== "approval" && (BUSY.test(recent.slice(-20).join("\n")) || COPILOT_BUSY_FOOTER.test(recent.at(-1) ?? ""));
  // An error or quota notice the agent is still working through is not one to raise: only one it stopped on is.
  if (busy && (attention === "error" || attention === "quota")) attention = null;
  const interrupted = !busy && attention === null && bottom8.some((l) => INTERRUPTED.some((re) => re.test(l)));
  const quotaResetsAt_sec = attention === "quota" ? parseQuotaResetSec(quotaLine!, now_ms) : null;
  const bottom14 = recent.slice(-14);
  const bottomText = bottom14.join("\n");
  const hasPicker =
    !busy &&
    (attention === "approval" ||
      INTERACTIVE_MENU.some((re) => re.test(bottomText)) ||
      (bottom14.some((l) => CURSOR_OPTION.test(l)) && bottom14.some((l) => MENU_FOOTER.test(l))));
  return { attention, busy, interactiveMenu: hasPicker, interrupted, quotaResetsAt_sec, tail };
}

export type SessionState = "working" | "waiting" | "idle";

export function stateOf(s: ScreenStatus): SessionState {
  if (s.attention === "approval") return "waiting";
  if (s.busy) return "working";
  return "idle";
}
