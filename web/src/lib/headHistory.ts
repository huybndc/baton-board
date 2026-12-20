import type { TranscriptPage, TranscriptTurn } from "./batonApi";
import type { ChatView } from "./chatModel";
import type { Mail } from "./mailbox";

export const noHeadReply = "Chưa có trả lời của nhạc trưởng";

export interface HeadMessage {
  id: string;
  at: number;
  text: string;
  author: Mail["author"];
  steps?: string[];
  deliveredAt?: number | null;
}

function questionOf(turn: TranscriptTurn): HeadMessage[] {
  const question = turn.rows.find(row => row.kind === "user" && row.text.trim());
  const at = Date.parse(turn.at ?? "") || 0;
  return question ? [{ id: "transcript:user", at, text: question.text, author: "huy" }] : [];
}

export function latestTranscriptReply(turns: TranscriptTurn[]): HeadMessage[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const text = turn.rows.filter(row => row.kind === "assistant" && row.text.trim()).map(row => row.text).join("\n\n");
    if (text) return [...questionOf(turn), { id: "transcript:reply", at: Date.parse(turn.at ?? "") || 0, text, author: "head" }];
  }
  return [];
}

export function transcriptMessages(turns: TranscriptTurn[]): HeadMessage[] {
  return turns.flatMap((turn, i) => {
    const steps = turn.rows.filter(row => row.kind === "tool").map(row => row.text);
    const messages = latestTranscriptReply([turn]);
    return (messages.length ? messages : questionOf(turn)).map(row => ({
      ...row, id: row.id + ":" + (turn.at ?? "") + ":" + i,
      ...(steps.length && row.author === "head" ? { steps } : {}),
    }));
  });
}

export async function readHeadReply(page: (older: string | null) => Promise<TranscriptPage>, history = false): Promise<HeadMessage[]> {
  let cursor: string | null = null;
  let question: HeadMessage[] = [];
  const seen = new Set<string>();
  do {
    const { view, older } = await page(cursor);
    if (view.status === "none" || view.status === "cleared") break;
    if (view.status !== "ok") throw new Error("Transcript unavailable");
    const reply = latestTranscriptReply(view.turns);
    if (reply.length) return history ? [...transcriptMessages(view.turns), ...question] : reply;
    if (!question.length) {
      const last = view.turns.slice().reverse().find(turn => turn.rows.some(row => row.kind === "user" && row.text.trim()));
      if (last) question = questionOf(last);
    }
    cursor = older;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  } while (true);
  return question;
}

/** The stream may split one assistant reply around tool calls and an unfinished text block. */
export function chatMessages(chat: ChatView): HeadMessage[] {
  const rows: HeadMessage[] = [];
  let reply: HeadMessage | undefined;
  let steps: string[] = [];
  const append = (text: string, at: number, id: string) => {
    if (!text.trim()) return;
    if (reply) reply.text += "\n\n" + text;
    else {
      reply = { id, at, text, author: "head", steps };
      rows.push(reply);
    }
  };
  chat.items.forEach((item, index) => {
    const id = "chat:" + index;
    if (item.k === "user") {
      reply = undefined; steps = [];
      if (item.text.trim()) rows.push({ id, at: item.at ?? 0, text: item.text, author: "huy" });
    } else if (item.k === "turn") { reply = undefined; steps = []; }
    else if (item.k === "tool") steps.push(item.name + (item.result?.output ? "\n" + item.result.output : ""));
    else if (item.k === "text") append(item.text, item.at ?? 0, id);
  });
  append(chat.live, chat.liveAt ?? 0, "live");
  return rows;
}

export function headHistory(mail: readonly Mail[], conversation: readonly HeadMessage[]): HeadMessage[] {
  const rows = conversation.map(row => ({ ...row }));
  for (const m of mail) {
    // Chat logs a direct send before its receipt. A terminal can record the same
    // prompt just after delivery. Match each direct receipt to one nearby send.
    const copy = m.author === "huy" && m.deliveredAt === m.at
      ? rows.slice().reverse().find(row => row.author === "huy" && row.deliveredAt === undefined && row.text.trim() === m.text.trim()
          && (row.id.startsWith("transcript:") || row.at <= m.at) && Math.abs(m.at - row.at) < 1000)
      : undefined;
    if (copy) copy.deliveredAt = m.deliveredAt;
    else rows.push({ ...m, id: "mail:" + m.id });
  }
  return rows.sort((a, b) => a.at - b.at);
}
