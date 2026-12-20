import { messageText } from "./composerList.ts";
// Keep the request and draft with their recipient while its composer is unmounted.
class MailDraft {
  private value: { text: string; sending: boolean; error: string };
  private listeners = new Set<() => void>();

  constructor(text: string) {
    this.value = { text, sending: false, error: "" };
  }
  snapshot = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(patch: Partial<typeof this.value>) {
    this.value = { ...this.value, ...patch };
    this.listeners.forEach(listener => listener());
  }
  edit(text: string) {
    if (!this.value.sending) this.update({ text, error: "" });
  }
  async send(deliver: (text: string) => Promise<void>, withImages = false) {
    const text = messageText(this.value.text);
    if ((!text && !withImages) || this.value.sending) return;
    this.update({ sending: true, error: "" });
    try {
      await deliver(text);
      this.update({ text: "", sending: false });
    } catch (e) {
      this.update({ sending: false, error: e instanceof Error ? e.message : "Không gửi được tin." });
    }
  }
}

const drafts = new Map<string, MailDraft>();
export function mailDraft(recipient: string, initialText = "") {
  let draft = drafts.get(recipient);
  if (!draft) {
    draft = new MailDraft(initialText);
    drafts.set(recipient, draft);
  }
  return draft;
}
