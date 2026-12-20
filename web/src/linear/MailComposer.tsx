import { agents, type Session } from "../fixtures/data";
import { PermissionLabel, SessionOptions } from "./Conversation";
import { filterSlashCommands, shouldOpenSlashPalette } from "../lib/slashCommands";
import { Glyph } from "./Glyph";
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { mailDraft } from "../lib/mailDraft";
import { messageText } from "../lib/composerList";
import { useAutoGrowTextarea } from "../lib/useAutoGrowTextarea";
import { composerKeys } from "./composerKeys";
import { useQuoteInput } from "./SelectionQuote";
import { AttachButton, ImageStrip, ImageViewerHost, useImages } from "./useImages";

export function MailComposer({ session, command, recipient, label, enabled, note, initialText, maxLength, deliver, showPicker = false, suggestions = [] }: {
  session?: Session; command?: (cmd: string) => void;
  recipient: string; label: string; enabled: boolean; note?: string; initialText?: string;
  maxLength?: number; deliver: (text: string, images: string[]) => Promise<void>; showPicker?: boolean; suggestions?: string[];
}) {
  const draft = mailDraft(recipient, initialText);
  const { text, sending, error } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const slash = useRef<HTMLDivElement>(null);
  const showSlash = shouldOpenSlashPalette(text);
  const items = session && command ? filterSlashCommands(session.agent, text) : [];
  useEffect(() => {
    const popup = slash.current;
    if (!popup) return;
    if (showSlash && items.length && document.activeElement === input.current) popup.showPopover();
    else popup.hidePopover();
  }, [showSlash, text, items.length]);
  const scope = useRef<HTMLDivElement>(null);
  const img = useImages(recipient, scope, enabled && !sending);
  useAutoGrowTextarea(input, text, recipient);
  useQuoteInput(input, value => draft.edit(value));
  const canSend = enabled && !sending && !img.uploading && (!!messageText(text) || img.shots.length > 0);
  const submit = () => {
    if (!canSend) return;
    void draft.send(async value => {
      await deliver(value, img.shots.map(x => x.name));
      img.clear();
    }, img.shots.length > 0);
  };
  return <div className="ln-mail-compose" ref={scope}>
    {note && <p>{note}</p>}
    {error && <p role="alert">{error}</p>}
    {suggestions.map(s => <button key={s} className="ln-btn sm" disabled={sending || !enabled} onClick={() => { draft.edit(s); input.current?.focus(); }}>{s}</button>)}
    <form {...img.dropZone} className="orca-entry" onSubmit={e => { e.preventDefault(); submit(); }}>
      <ImageStrip img={img} />
      <textarea id={inputId} rows={1} data-quote-input ref={input} aria-label={label} placeholder={session ? `Nhắn cho ${agents[session.agent].name} hoặc gõ / để chọn lệnh…` : label} maxLength={maxLength}
        value={text} readOnly={sending} {...composerKeys(value => draft.edit(value), submit)} />
      <div className="ch-bar orca-controls">
        {showPicker && <fieldset disabled={!enabled || sending}><AttachButton img={img} /></fieldset>}
        {session && command && !session.uid.startsWith("chat:") && <>
          <button type="button" disabled={!!text && !showSlash} popoverTarget={inputId + "-slash"} aria-label="Lệnh nhanh"><Glyph name="Slash" /></button>
          <div ref={slash} id={inputId + "-slash"} popover="auto" className="orca-pop orca-slash">
            {items.map(item => <button key={item.cmd} type="button"
              popoverTarget={inputId + "-slash"} popoverTargetAction="hide"
              onClick={() => { draft.edit(item.cmd + " "); input.current?.focus(); }}>{item.cmd}</button>)}
          </div>
          <SessionOptions session={session} command={command} disabled={!enabled || sending || !!text || !!img.shots.length} />
        </>}
        {session?.uid.startsWith("chat:") && <PermissionLabel mode={session.mode} />}
        {session?.uid.startsWith("chat:") && <button type="button" className="orca-model" onClick={() => command?.("/model")}><code>{session.model || "Model"}</code><Glyph name="ChevronDown" /></button>}
        <button type="submit" className="orca-send" aria-label="Gửi" disabled={!canSend}><Glyph name="ArrowUp" /></button>
      </div>
      {/^• /m.test(text) && <small>Enter thêm mục / Enter 2 lần hoặc Ctrl+Enter gửi</small>}
    </form>
    <ImageViewerHost img={img} />
  </div>;
}
