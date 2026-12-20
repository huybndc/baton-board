// A message as the agent wrote it, shared by "Hội thoại" and "Hộp thư".
import { useMemo, useState, type ReactNode } from "react";

export function CopyBtn({ text, label = "Sao chép" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };
  return (
    <button type="button" onClick={() => void copy()} className="ln-btn sm ghost ln-copy">
      {copied ? "Đã chép" : label}
    </button>
  );
}

function inlineText(text: string, bold: boolean): ReactNode[] {
  const tokens = bold
    ? /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\((?:[^()\s]|\([^()\s]*\))+\))/g
    : /(`[^`\n]+`)/g;
  return text.split(tokens).map((token, i) => {
    if (i % 2 === 0) return token;
    if (token.startsWith("`")) return <code key={i} className="ln-mono rounded border border-[var(--k-line)] bg-[var(--k-inset)] px-1 py-0.5 text-xs text-[var(--k-accent-ink-9)]">{token.slice(1, -1)}</code>;
    if (token.startsWith("**")) return <strong key={i}>{inlineText(token.slice(2, -2), true)}</strong>;
    const split = token.indexOf("](");
    const label = token.slice(1, split);
    const href = token.slice(split + 2, -1);
    const url = URL.parse(href, "https://baton.invalid/");
    if (!url || !["https:", "http:", "mailto:"].includes(url.protocol)) return label;
    return <a key={i} className="underline text-[var(--k-accent-ink)]" href={href} target="_blank" rel="noopener noreferrer">{inlineText(label, true)}</a>;
  });
}

// Group adjacent lines into paragraphs or lists before rendering inline formatting.
function prose(raw: string, bold: boolean) {
  const groups: { kind: "text" | "ul" | "ol"; lines: string[]; start?: number }[] = [];
  for (const line of raw.split("\n")) {
    const marker = bold && /^ {0,3}(?:([-*+])|(\d+)[.)])\s+(.+)$/.exec(line);
    const kind = marker ? (marker[1] ? "ul" : "ol") : "text";
    let group = groups.at(-1);
    if (group?.kind !== kind) {
      group = { kind, lines: [], start: marker && marker[2] ? Number(marker[2]) : undefined };
      groups.push(group);
    }
    group.lines.push(marker ? marker[3] : line);
  }
  return groups.map(({ kind, lines, start }, i) => {
    if (kind === "text") return lines.join("\n").split(/\n{2,}/).map((paragraph, j) =>
      <div key={i + "-" + j} className="whitespace-pre-wrap break-words">{inlineText(paragraph, bold)}</div>);
    const items = lines.map((line, j) => <li key={j}>{inlineText(line, bold)}</li>);
    return kind === "ol" ? <ol key={i} start={start} className="list-decimal pl-5">{items}</ol>
      : <ul key={i} className="list-disc pl-5">{items}</ul>;
  });
}

interface TextSegment {
  type: "text" | "code";
  lang?: string;
  body: string;
}

function splitCodeBlocks(raw: string): TextSegment[] {
  const out: TextSegment[] = [];
  // An unfinished fence is still a code block while a reply streams in.
  const re = /^ {0,3}(`{3,})[ \t]*([^`\s]*)[^`\n]*\r?\n([\s\S]*?)(?:^ {0,3}\1`*[ \t]*\r?$|(?![\s\S]))/gm;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) out.push({ type: "text", body: raw.slice(last, m.index) });
    out.push({ type: "code", lang: m[2] || undefined, body: m[3].replace(/\r?\n$/, "") });
    last = re.lastIndex;
  }
  if (last < raw.length) out.push({ type: "text", body: raw.slice(last) });
  return out.length ? out : [{ type: "text", body: raw }];
}

/** `bold` also draws **words** in bold. */
export function MessageBody({ text, bold = false, compact = false }: { text: string; bold?: boolean; compact?: boolean }) {
  const parts = useMemo(() => splitCodeBlocks(text), [text]);
  return (
    <div className={`flex flex-col text-[var(--k-ink)] ${compact ? "gap-1 text-bt-md leading-5" : "gap-2 text-[13.5px] leading-6"}`}>
      {parts.map((part, idx) =>
        part.type === "code" ? (
          <div key={idx} className="overflow-hidden rounded-md border border-[var(--k-line)] bg-[var(--k-inset)]">
            <div className="flex items-center justify-between border-b border-[var(--k-line)] bg-[var(--k-card-deep)] px-3 py-1 ln-mono text-[11px] text-[var(--k-mute)]">
              <span>{part.lang ?? "code"}</span>
              {!compact && <CopyBtn text={part.body} label="Chép code" />}
            </div>
            <pre className="m-0 whitespace-pre-wrap break-words p-3 ln-mono text-xs leading-5 text-[var(--k-ink-4)]">
              {part.body}
            </pre>
          </div>
        ) : (
          <div key={idx}>{prose(part.body, bold)}</div>
        ),
      )}
    </div>
  );
}
