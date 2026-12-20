import { useState, useSyncExternalStore } from "react";
import { Icon } from "./ui";

const KEY = "baton:workspace-names";
const EVENT = "baton:workspace-names";

function read(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

let cache = read();
function subscribe(on: () => void) {
  const sync = () => {
    cache = read();
    on();
  };
  addEventListener(EVENT, sync);
  addEventListener("storage", sync);
  return () => {
    removeEventListener(EVENT, sync);
    removeEventListener("storage", sync);
  };
}

export function useWorkspaceNames() {
  return useSyncExternalStore(subscribe, () => cache);
}

/** Default label is the folder path; a custom name replaces it everywhere until cleared. */
export function useWorkspaceName(dir: string) {
  const names = useWorkspaceNames();
  const rename = (label: string) => {
    const next = { ...read() };
    const clean = label.trim();
    if (!clean || clean === dir) delete next[dir];
    else next[dir] = clean.slice(0, 40);
    localStorage.setItem(KEY, JSON.stringify(next));
    dispatchEvent(new Event(EVENT));
  };
  return { name: names[dir] ?? dir, custom: dir in names, rename };
}

export function WsLabel({ dir }: { dir: string }) {
  return <>{useWorkspaceName(dir).name}</>;
}

/** Double-click (or the pencil on touch screens) to rename; Enter saves, Esc cancels, empty restores the path. */
export function WorkspaceName({ dir, className = "" }: { dir: string; className?: string }) {
  const { name, custom, rename } = useWorkspaceName(dir);
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <input
        autoFocus
        defaultValue={name}
        aria-label={`Tên workspace ${dir}`}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          rename(e.currentTarget.value);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setEditing(false);
        }}
        className={`h-6 min-w-0 flex-1 rounded-sm border border-bt-accent bg-bt-term px-1 text-bt-sm text-bt-ink2 outline-none ${className}`}
      />
    );
  return (
    <span className={`group/ws flex min-w-0 items-center gap-1 ${className}`}>
      <span
        onDoubleClick={() => setEditing(true)}
        title={custom ? `${dir} - nháy đúp để đổi tên` : "Nháy đúp để đổi tên"}
        className={`cursor-text select-none truncate text-bt-sm ${custom ? "font-semibold text-bt-ink2" : "text-bt-mute"}`}
      >
        {name}
      </span>
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label={`Đổi tên workspace ${name}`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-bt-mute hover:text-bt-ink2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/ws:opacity-100 [@media(hover:hover)]:focus:opacity-100"
      >
        <Icon name="pencil" size={14} />
      </button>
    </span>
  );
}
