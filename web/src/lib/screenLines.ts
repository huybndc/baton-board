// Extracts meaningful terminal output lines for previews and conductor mailbox cards,
// stripping ANSI codes and CLI chrome (borders, empty prompts, status footers).

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

const SCREEN_CHROME_RE: RegExp[] = [
  /^[\s\u2500-\u259f\-=_]+$/,
  /auto mode|shift\+tab to cycle|esc to (cancel|interrupt)|\? for shortcuts|ctrl\+o to expand|Tip: /i,
  /^[❯›>]\s*$/,
  /\/effort|\u00b7 Gemini \d|Press up to edit queued|alt\+m to send/,
  /^›\s*Ask Codex to do anything/i,
  /^←\s*for agents\s*\u00b7/i,
  /^GPT-\d[^\n]*\u00b7\s*~\//i,
];

export function isScreenChrome(line: string): boolean {
  const t = line.trim();
  return t === "" || SCREEN_CHROME_RE.some((re) => re.test(t));
}

export function linesFromScreen(rawScreen: string): string[] {
  const clean = rawScreen.replace(ANSI_RE, "").replace(/\r/g, "");
  const all = clean.split("\n").map((l) => l.trimEnd());
  const meaningful = all.filter((l) => !isScreenChrome(l));
  if (meaningful.length > 0) return meaningful.slice(-30);
  while (all.length > 0 && all[all.length - 1].trim() === "") all.pop();
  return all.slice(-30);
}

// Only display CLI chrome. These labels never grant permission or change a session.
export function terminalOptions(screen: string): { model?: string; mode?: string } {
  const result: { model?: string; mode?: string } = {};
  for (const line of screen.split("\n").slice(-12).map(s => s.trim())) {
    const match = /^(gpt-[\w.-]+)(?:\s+\w+)?\s+\u00b7\s+~\//i.exec(line)
      ?? /^((?:Opus|Sonnet|Haiku) \d+(?:\.\d+)?)\s+\u00b7\s+Claude\b/i.exec(line)
      ?? /^(?:auto|Antigravity CLI|Copilot CLI)\s+\u00b7\s+((?:Gemini|MAI) [\w .-]+)(?:\s+\u00b7|$)/i.exec(line);
    if (match) result.model = match[1].trim();
    if (/^⏵⏵\s+auto mode on\s+\(shift\+tab to cycle\)/i.test(line)) result.mode = "auto";
  }
  return result;
}
