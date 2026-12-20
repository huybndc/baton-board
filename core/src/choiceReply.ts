// The CLI can replace its dialog between an HTTP read and the click, or while
// processing arrow keys. Only confirm after observing the requested position.
import { isDeepStrictEqual } from "node:util";
import { parseReplyChoice } from "./prompt.ts";

interface Terminal {
  screen(): string | null;
  send(bytes: string): boolean;
  wait(): Promise<void>;
}

export async function replyToChoice(body: Record<string, unknown>, terminal: Terminal): Promise<boolean> {
  const read = () => parseReplyChoice(terminal.screen() ?? "");
  const shown = read();
  const index = body.optionIndex;
  if (body.cancel === true) {
    return Boolean(shown) && isDeepStrictEqual(shown, body.expectedChoice) &&
      index === undefined && body.text === undefined && terminal.send("\x1b");
  }
  if (!shown || !isDeepStrictEqual(shown, body.expectedChoice) ||
      typeof index !== "number" || !Number.isInteger(index) || !shown.options[index]) return false;
  const text = body.text;
  if (index === shown.otherIndex) {
    if (typeof text !== "string" || !text.trim() || text.length > 4000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return false;
  } else if (text !== undefined) return false;

  const confirm = () => terminal.send(typeof text === "string"
    ? `\x1b[200~${text.trim().replace(/\r?\n/g, " ")}\x1b[201~\r` : "\r");
  if (shown.selected === index) return confirm();
  const delta = index - shown.selected;
  if (!terminal.send((delta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(delta)))) return false;
  for (let attempt = 0; attempt < 5; attempt++) {
    await terminal.wait();
    const current = read();
    if (!current || !isDeepStrictEqual({ ...current, selected: shown.selected }, shown)) return false;
    if (current.selected === index) return confirm();
  }
  return false;
}
