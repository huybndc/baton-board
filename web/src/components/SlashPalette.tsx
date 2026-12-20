import { agents, type DisplayAgentId } from "../fixtures/data";
import { SLASH_KIND_LABEL, type SlashCommandItem } from "../lib/slashCommands";

export interface SlashPaletteProps {
  agent: DisplayAgentId;
  items: SlashCommandItem[];
  activeIndex: number;
  disabled?: boolean;
  onHover: (index: number) => void;
  onSelect: (item: SlashCommandItem) => void;
  onSendRawSlash: () => void;
}

/**
 * Floating slash-command palette above the session composer.
 * Built with DESIGN.md `--bt-*` tokens so both current and Linear layouts can reuse it.
 */
export function SlashPalette({
  agent,
  items,
  activeIndex,
  disabled = false,
  onHover,
  onSelect,
  onSendRawSlash,
}: SlashPaletteProps) {
  return (
    <div
      role="listbox"
      aria-label={`Lệnh nhanh cho ${agents[agent].name}`}
      className="absolute right-0 bottom-[calc(100%+8px)] left-0 z-20 overflow-hidden rounded-lg border border-bt-line2 bg-bt-raised shadow-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bt-line bg-bt-chrome px-3 py-1.5 text-bt-xs text-bt-mute">
        <span>
          <b className="text-bt-ink2">Lệnh nhanh cho {agents[agent].name}</b> — gõ tiếp để lọc hoặc chọn
        </span>
        <span className="hidden sm:inline">↑/↓ chọn - Tab điền - Enter chạy - Esc đóng</span>
      </div>

      <div className="max-h-60 overflow-y-auto p-1">
        {items.length === 0 ? (
          <div className="px-2 py-3 text-bt-sm text-bt-mute">
            Không có lệnh gợi ý khớp — nhấn Enter để gửi thẳng sang CLI.
          </div>
        ) : (
          items.map((item, idx) => {
            const selected = idx === activeIndex;
            return (
              <button
                key={item.cmd}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={disabled}
                onMouseEnter={() => onHover(idx)}
                onMouseDown={(e) => {
                  // Keep textarea focus while picking an item
                  e.preventDefault();
                }}
                onClick={() => onSelect(item)}
                className={`flex w-full items-center gap-3 rounded px-2 py-1.5 text-left transition-colors disabled:opacity-50 ${
                  selected ? "bg-bt-accent/25 text-bt-ink2" : "hover:bg-bt-hover"
                }`}
              >
                <span className="w-28 shrink-0 font-mono text-bt-sm font-semibold text-bt-run">
                  {item.cmd}
                  {item.argsHint && <span className="ml-1 font-normal text-bt-mute">{item.argsHint}</span>}
                </span>
                <span className="min-w-0 flex-1 truncate text-bt-sm text-bt-ink">{item.desc}</span>
                <span className="hidden shrink-0 rounded border border-bt-line2 px-1.5 text-bt-xs text-bt-mute sm:inline">
                  {SLASH_KIND_LABEL[item.kind]}
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-bt-line bg-bt-chrome px-3 py-1.5 text-bt-xs text-bt-mute">
        <span>
          Gửi trực tiếp <code className="font-mono text-bt-ink">/</code> sang CLI (không bấm Enter) để xem menu gốc
        </span>
        <button
          type="button"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onSendRawSlash}
          className="inline-flex h-6 items-center rounded border border-bt-run/50 bg-bt-raised px-2 text-bt-xs font-semibold text-bt-run transition-colors hover:bg-bt-hover disabled:opacity-50"
        >
          Gửi / sống sang CLI
        </button>
      </div>
    </div>
  );
}
