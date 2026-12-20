/** The built page names its bundle by content hash, so a different name means a new build is being served. */
export function entryScript(html: string): string | null {
  return html.match(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/)?.[1] ?? null;
}

/** The newer build to tell about: not the one running, and not one already put off. */
export function newerBuild(running: string | null, served: string | null, dismissed: string | null): string | null {
  return running && served && served !== running && served !== dismissed ? served : null;
}

/** "Bản 4/12 - 17:16" in the viewer's local time; null when the time is unreadable. */
export function versionLabel(builtAt: string): string | null {
  const d = new Date(builtAt);
  if (Number.isNaN(d.getTime())) return null;
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `Bản ${d.getDate()}/${d.getMonth() + 1} - ${hm}`;
}

export const VERSION_CHECK_MS = 30_000;

const KEY = "baton:composer-stash";
const KEEP_MS = 60_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function tabStore(): Store | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Keeps what is typed in a session's composer across one reload of the same page. */
export function stashComposer(path: string, text: string, now = Date.now(), store = tabStore()): void {
  try {
    if (text) store?.setItem(KEY, JSON.stringify({ path, text, at: now }));
    else store?.removeItem(KEY);
  } catch {
    // storage blocked or full: the reload still happens
  }
}

export function readComposerStash(path: string, now = Date.now(), store = tabStore()): string {
  try {
    const saved = JSON.parse(store?.getItem(KEY) ?? "null") as { path?: unknown; text?: unknown; at?: unknown } | null;
    if (!saved || saved.path !== path || typeof saved.text !== "string" || typeof saved.at !== "number") return "";
    return now - saved.at <= KEEP_MS ? saved.text : "";
  } catch {
    return "";
  }
}

export function clearComposerStash(store = tabStore()): void {
  try {
    store?.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
