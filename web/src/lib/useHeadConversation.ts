import { useEffect, useMemo, useState } from "react";
import { fetchTranscriptPage } from "./batonApi";
import { CHAT_UID, useChat } from "./chatApi";
import { chatMessages, headHistory, noHeadReply, readHeadReply, type HeadMessage } from "./headHistory";
import { readBox, type Box } from "./mailbox";
import type { HeadBand } from "./mindMap";

const empty: HeadMessage[] = [];

export function useHeadConversation(head: HeadBand | undefined, box: Box | undefined, live: boolean, selected: boolean) {
  const uid = live ? head?.brain?.uid : undefined;
  const chatId = uid?.startsWith(CHAT_UID) ? uid.slice(CHAT_UID.length) : null;
  const { meta, view, error } = useChat(chatId, selected ? undefined : head?.brain?.activityAt_ms ?? 0);
  const terminal = chatId ? undefined : uid;
  const cwd = head?.brain?.rawCwd;
  const external = live && head && !head.brain && !selected && box?.preview ? head.id : undefined;
  const mailAt = external ? box?.previewAt : undefined;
  const key = terminal ?? external;
  const [saved, setSaved] = useState<{ key: string; rows: HeadMessage[]; failed?: boolean }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function load(id: string) {
      try {
        if (terminal && document.hidden) return;
        const rows = terminal
          ? await readHeadReply(older => fetchTranscriptPage(terminal, cwd, older, signal), selected)
          : headHistory((await readBox(id, false, signal)).messages ?? [], empty);
        if (!signal.aborted) setSaved({ key: id, rows });
      } catch {
        if (!signal.aborted) setSaved(prev => ({ key: id, rows: prev?.key === id ? prev.rows : empty, failed: true }));
      } finally {
        if (!signal.aborted && terminal) timer = window.setTimeout(() => void load(id), 5000);
      }
    }
    void load(key);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [key, terminal, cwd, mailAt, selected]);

  const snapshot = saved?.key === key ? saved : undefined;
  const rows = useMemo(() => chatId ? (meta?.id === chatId ? chatMessages(view) : empty) : snapshot?.rows ?? empty,
    [chatId, meta, view, snapshot]);
  const history = useMemo(() => headHistory(box?.messages ?? [], rows), [rows, box?.messages]);
  const reply = (head?.brain ? rows : history).slice().reverse().find(row => row.author === "head");
  const pending = (chatId && meta?.id !== chatId) || (key && !snapshot);
  const placeholder = error || snapshot?.failed ? "Không đọc được hội thoại." : pending ? "Đang đọc hội thoại…" : noHeadReply;
  const excerpt = reply?.text.trim().split("\n", 1)[0].replace(/\*\*(.+?)\*\*/g, "$1").slice(0, 240) || placeholder;
  return { history, reply, placeholder, excerpt };
}
