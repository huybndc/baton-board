import type { AnsiLine } from "./ansi";

export interface ApprovalOption {
  lineIndex: number;
  optionIndex: number;
  number?: number;
  label: string;
  selected: boolean;
}

export interface ApprovalMenu {
  options: ApprovalOption[];
  selectedIndex: number;
}

const CURSOR_RE = /^[❯›>▸►●*]/;
const NUMBERED_OPT_RE = /^\s*(?:([❯›>▸►●*])\s*)?(\d+)[.)]\s+(.+)$/;
const APPROVAL_CONTEXT_RE =
  /do you want to (proceed|make this edit|create|run|allow)|trust (the files in )?this folder|Yes, I trust this folder|allow (once|always)|allow for this session|waiting for (your )?approval|Enter to (confirm|select)|Approve this|select (a )?model|choose (a )?model|switch model|select effort|reasoning effort|esc to (cancel|go back)|chạy lệnh|cho phép|duyệt|\(y\/n\)|\[Y\/n\]|\[y\/N\]/i;

function unwrapBoxBorders(line: string): string {
  // Strip outer box drawing borders like "│ ❯ 1. Yes │" while keeping inner indent.
  return line.replace(/^\s*[│┃|]\s?/, "").replace(/\s?[│┃|]\s*$/, "");
}

function lineHasHighlightBg(line: AnsiLine): boolean {
  return line.spans.some((s) => Boolean(s.style.bg || s.style.inverse) && s.text.trim().length > 0);
}

const FRAME_ONLY_RE = /^[\s\u2500-\u259f\-=|]*$/;
const KEY_HINT_RE =
  /esc to (cancel|go back|exit|reject)|enter to (confirm|select|submit|continue)|↑\s*\/\s*↓|arrow keys|to navigate|tab to amend|ctrl\+e to explain|ctrl[-+]g to edit|shift\+tab to approve/i;

/**
 * A live selection box is the last thing the CLI draws: below its final option there is only the
 * option's own wrapped text, box borders and key hints. Anything else (more prose, a "done" line,
 * the input prompt, the mode footer) means the list is old output or a draft, not a waiting dialog.
 */
function isAtScreenBottom(lines: AnsiLine[], lastOptionIndex: number): boolean {
  const optionIndent = unwrapBoxBorders(lines[lastOptionIndex].text).search(/\S/);
  let wrapping = true;
  for (let i = lastOptionIndex + 1; i < lines.length; i++) {
    const text = unwrapBoxBorders(lines[i].text);
    if (FRAME_ONLY_RE.test(text)) {
      wrapping = false;
      continue;
    }
    if (KEY_HINT_RE.test(text)) {
      wrapping = false;
      continue;
    }
    if (wrapping && text.search(/\S/) > optionIndent) continue;
    return false;
  }
  return true;
}

/**
 * Detects a selectable CLI approval menu that is waiting at the bottom of the screen.
 * Clicking a detected option sends keys, so anything doubtful returns null.
 */
export function detectApprovalMenu(lines: AnsiLine[], hintApproval = false): ApprovalMenu | null {
  if (lines.length === 0) return null;

  // Scan the bottom 30 lines where CLI prompts live.
  const startScan = Math.max(0, lines.length - 30);
  const windowText = lines
    .slice(startScan)
    .map((l) => l.text)
    .join("\n");
  const hasContext = hintApproval || APPROVAL_CONTEXT_RE.test(windowText);

  // Strategy 1: Numbered options (1., 2., 3., ...) near the bottom.
  interface Candidate {
    lineIndex: number;
    num: number;
    hasCursor: boolean;
    hasHighlight: boolean;
    label: string;
  }

  // A selection box marks exactly one option: by cursor, or else by a highlight the others lack.
  const selectedOption = (group: Candidate[]): number => {
    for (const marked of [(c: Candidate) => c.hasCursor, (c: Candidate) => c.hasHighlight]) {
      const hits = group.filter(marked);
      if (hits.length > 0) return hits.length === 1 ? group.indexOf(hits[0]) : -1;
    }
    return -1;
  };

  const candidates: Candidate[] = [];
  for (let i = startScan; i < lines.length; i++) {
    const raw = unwrapBoxBorders(lines[i].text);
    const m = NUMBERED_OPT_RE.exec(raw);
    if (!m) continue;
    const num = Number(m[2]);
    if (!Number.isFinite(num) || num < 1 || num > 9) continue;
    candidates.push({
      lineIndex: i,
      num,
      hasCursor: Boolean(m[1]),
      hasHighlight: lineHasHighlightBg(lines[i]),
      label: m[3].trim(),
    });
  }

  // Group into contiguous sequential blocks starting at 1 (1, 2, ...).
  // Allow small gaps (up to 3 lines) for wrapped option descriptions.
  let bestGroup: Candidate[] | null = null;
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].num !== 1) continue;
    const group: Candidate[] = [candidates[i]];
    for (let j = i + 1; j < candidates.length; j++) {
      const prev = group[group.length - 1];
      const cur = candidates[j];
      if (cur.num === prev.num + 1 && cur.lineIndex - prev.lineIndex <= 4) {
        group.push(cur);
      } else if (cur.num === 1) {
        break;
      }
    }
    if (group.length >= 2 && selectedOption(group) >= 0 && isAtScreenBottom(lines, group[group.length - 1].lineIndex)) {
      bestGroup = group;
    }
  }

  if (bestGroup) {
    const selectedIndex = selectedOption(bestGroup);

    return {
      selectedIndex,
      options: bestGroup.map((c, idx) => ({
        lineIndex: c.lineIndex,
        optionIndex: idx,
        number: c.num,
        label: c.label,
        selected: idx === selectedIndex,
      })),
    };
  }

  // Strategy 2: Unnumbered cursor-marked menu when approval context is present.
  if (hasContext) {
    const cursorIdx = (() => {
      for (let i = lines.length - 1; i >= startScan; i--) {
        const clean = unwrapBoxBorders(lines[i].text).trimStart();
        if (CURSOR_RE.test(clean) && clean.length > 2) return i;
      }
      return -1;
    })();

    if (cursorIdx >= 0) {
      const rawCursor = unwrapBoxBorders(lines[cursorIdx].text);
      const baseIndent = rawCursor.search(/\S/);
      const block: { lineIndex: number; label: string; selected: boolean }[] = [];

      const isOptionSibling = (idx: number): string | null => {
        const text = unwrapBoxBorders(lines[idx].text);
        const trimmed = text.trim();
        if (!trimmed || /^[─━\-=╭╮╰╯┌┐└┘]+$/.test(trimmed)) return null;
        if (/esc to|enter to confirm|↑\/↓|arrow keys/i.test(trimmed)) return null;
        const indent = text.search(/\S/);
        if (Math.abs(indent - baseIndent) > 3) return null;
        return trimmed.replace(/^[❯›>▸►●*]\s*/, "").trim();
      };

      // Walk upward from cursorIdx
      let top = cursorIdx;
      while (top > startScan) {
        const lbl = isOptionSibling(top - 1);
        if (!lbl || lbl.endsWith(":") || lbl.endsWith("?") || APPROVAL_CONTEXT_RE.test(lbl)) break;
        top -= 1;
      }

      // Walk downward from cursorIdx
      let bottom = cursorIdx;
      while (bottom + 1 < lines.length) {
        const lbl = isOptionSibling(bottom + 1);
        if (!lbl) break;
        bottom += 1;
      }

      if (bottom - top + 1 >= 2 && bottom - top + 1 <= 6 && isAtScreenBottom(lines, bottom)) {
        for (let i = top; i <= bottom; i++) {
          const lbl = isOptionSibling(i);
          if (lbl) {
            block.push({ lineIndex: i, label: lbl, selected: i === cursorIdx });
          }
        }
        const selectedIndex = block.findIndex((b) => b.selected);
        if (block.length >= 2 && selectedIndex >= 0) {
          return {
            selectedIndex,
            options: block.map((b, idx) => ({
              lineIndex: b.lineIndex,
              optionIndex: idx,
              label: b.label,
              selected: idx === selectedIndex,
            })),
          };
        }
      }
    }
  }

  return null;
}

/**
 * Computes the key sequence to move from `selectedIndex` to `targetIndex` and press Enter.
 */
export function keysForOptionClick(selectedIndex: number, targetIndex: number): string[] {
  const delta = targetIndex - selectedIndex;
  const keys: string[] = [];
  if (delta > 0) {
    for (let i = 0; i < Math.min(delta, 15); i++) keys.push("Down");
  } else if (delta < 0) {
    for (let i = 0; i < Math.min(-delta, 15); i++) keys.push("Up");
  }
  keys.push("Enter");
  return keys;
}
