import { useLayoutEffect, useRef, useState } from "react";
import type { ApprovalOption } from "../lib/approvalMenu";
import { ZOOM_MIN_FONT_SIZE } from "../lib/terminalFit";
import { AnsiTerminal } from "./AnsiTerminal";

export interface InteractiveTerminalBoxProps {
  mode: "review" | "picker";
  raw: string;
  plainText: string;
  disabled?: boolean;
  demoInteractive?: boolean;
  onPickOption: (raw: string, option: ApprovalOption) => void | Promise<void>;
  onCopiedSelection?: (text: string) => void;
  onClosePicker?: () => void;
}

const FIT_OPTS = {
  fitToWidth: true,
  minFontSize: ZOOM_MIN_FONT_SIZE,
  keepSizeOnOverflow: true,
  wrap: true,
} as const;

/**
 * Embedded live CLI picker box surfaced right inside Chat view when the session opens `/model`,
 * `/effort`, slash menus, or waits for command approval.
 */
export function InteractiveTerminalBox({
  mode,
  raw,
  plainText,
  disabled = false,
  demoInteractive = false,
  onPickOption,
  onCopiedSelection,
  onClosePicker,
}: InteractiveTerminalBoxProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [raw]);

  const isReview = mode === "review";

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(plainText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div
      data-testid="interactive-terminal-box"
      className={`overflow-hidden rounded-lg border ${isReview ? "border-bt-warn" : "border-bt-accent"}`}
      style={{ backgroundColor: "var(--term-bg)" }}
    >
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-bt-line px-3 py-1.5 text-bt-xs ${
          isReview ? "bg-bt-warn/10 text-bt-warn" : "bg-bt-accent/15 text-bt-ink2"
        }`}
      >
        <span className="font-semibold">
          {isReview
            ? "Terminal đang chờ duyệt — click trực tiếp dòng lựa chọn hoặc bấm ↑/↓/Enter/Esc"
            : "Hộp chọn trực tiếp từ CLI — click dòng hoặc dùng phím ↑ / ↓ / Enter / Esc"}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void copyAll()}
            className="inline-flex h-6 items-center rounded border border-bt-line2 bg-bt-chrome px-2 text-bt-xs text-bt-mute transition-colors hover:bg-bt-hover hover:text-bt-ink2"
          >
            {copied ? "Đã chép" : "Sao chép"}
          </button>
          {!isReview && onClosePicker && (
            <button
              type="button"
              onClick={onClosePicker}
              title="Gửi Esc để đóng hộp chọn CLI"
              className="inline-flex h-6 items-center rounded border border-bt-line2 bg-bt-chrome px-2 text-bt-xs text-bt-mute transition-colors hover:bg-bt-hover hover:text-bt-ink2"
            >
              Esc
            </button>
          )}
        </div>
      </div>
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="max-h-[42vh] overflow-x-hidden overflow-y-auto p-3"
      >
        <AnsiTerminal
          {...FIT_OPTS}
          raw={raw}
          approvalHint
          disabled={disabled}
          demoInteractive={demoInteractive}
          onPickOption={onPickOption}
          onCopiedSelection={onCopiedSelection}
        />
      </div>
    </div>
  );
}
