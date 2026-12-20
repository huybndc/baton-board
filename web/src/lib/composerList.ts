// Returns a replacement and caret only for a marker at the start of the current line.
export function bulletInput(value: string, start: number, end: number, composing: boolean) {
  if (composing || start !== end || !/(^|\n)- $/.test(value.slice(0, start))) return null;
  return { value: value.slice(0, start - 2) + "• " + value.slice(end), caret: start };
}

export function handlesEnter(key: string, shift: boolean, composing: boolean, code: number) {
  return key === "Enter" && !shift && !composing && code !== 229;
}

export function bulletEnter(value: string, start: number, end: number, modifier: boolean) {
  const line = value.slice(0, start).split("\n").at(-1) ?? "";
  if (modifier || !line.startsWith("• ") || (line.trim() === "•" && !value.slice(end).trim())) return null;
  return { value: value.slice(0, start) + "\n• " + value.slice(end), caret: start + 3 };
}

export function messageText(text: string) {
  return text.replace(/(?:^|\n)•[ \t]*$/, "").trim();
}
