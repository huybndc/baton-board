import { useEffect, useMemo, useRef, useState } from "react";
import { parseAnsi, resolveSpanCss, trimTrailingEmptyAnsiLines, type AnsiLine } from "../lib/ansi";
import { themedSpanCss } from "../lib/ansiContrast";
import { detectApprovalMenu, type ApprovalOption } from "../lib/approvalMenu";
import { sendableMenu } from "../lib/choice";
import {
  DEFAULT_CHAR_WIDTH_RATIO,
  DEFAULT_MIN_FONT_SIZE,
  computeFitFontSize,
  hangingIndentColumns,
  measureMonoCharRatio,
  measureScreenColumns,
  terminalSurfaceLayout,
} from "../lib/terminalFit";
import { useTerminalPrefs } from "../lib/terminalPrefs";

export interface AnsiTerminalProps {
  raw: string;
  maxLines?: number;
  approvalHint?: boolean;
  interactive?: boolean;
  disabled?: boolean;
  demoInteractive?: boolean;
  alignBottom?: boolean;
  fitToWidth?: boolean;
  minFontSize?: number;
  keepSizeOnOverflow?: boolean;
  /** Soft-wrap long lines (hanging indent keeps blocks readable) so the surface never scrolls sideways. */
  wrap?: boolean;
  className?: string;
  onPickOption?: (raw: string, option: ApprovalOption) => void | Promise<void>;
  onCopiedSelection?: (text: string) => void;
}

function hasTextSelection(): boolean {
  try {
    return Boolean(window.getSelection()?.toString());
  } catch {
    return false;
  }
}

export function AnsiTerminal({
  raw,
  maxLines,
  approvalHint = false,
  interactive = true,
  disabled = false,
  demoInteractive = false,
  alignBottom = false,
  fitToWidth = false,
  minFontSize = DEFAULT_MIN_FONT_SIZE,
  keepSizeOnOverflow = false,
  wrap = false,
  className = "",
  onPickOption,
  onCopiedSelection,
}: AnsiTerminalProps) {
  const [prefs] = useTerminalPrefs();
  const [demoPickedIndex, setDemoPickedIndex] = useState<number | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [containerWidthPx, setContainerWidthPx] = useState(0);
  const [charWidthRatio, setCharWidthRatio] = useState(DEFAULT_CHAR_WIDTH_RATIO);

  const lines: AnsiLine[] = useMemo(() => {
    const parsed = trimTrailingEmptyAnsiLines(parseAnsi(raw));
    if (parsed.length === 0) return [{ text: "(chưa có nội dung terminal)", spans: [{ text: "(chưa có nội dung terminal)", style: { dim: true } }] }];
    if (maxLines && parsed.length > maxLines) {
      return parsed.slice(-maxLines);
    }
    return parsed;
  }, [raw, maxLines]);

  const maxColumns = useMemo(() => (fitToWidth ? measureScreenColumns(lines) : 0), [fitToWidth, lines]);

  useEffect(() => {
    if (!fitToWidth) return;
    const host = hostRef.current;
    if (!host) return;

    const updateWidth = () => {
      const next = host.clientWidth;
      if (next > 0) setContainerWidthPx(next);
    };
    updateWidth();

    const surface = surfaceRef.current;
    if (surface && typeof window !== "undefined") {
      const ff = window.getComputedStyle(surface).fontFamily;
      if (ff) setCharWidthRatio(measureMonoCharRatio(ff));
    }

    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updateWidth());
    ro.observe(host);
    return () => ro.disconnect();
  }, [fitToWidth]);

  const fit = useMemo(() => {
    if (!fitToWidth) return null;
    return computeFitFontSize({
      containerWidthPx,
      columns: maxColumns,
      maxFontSize: prefs.fontSize,
      // The floor never enlarges text past the size chosen in Settings.
      minFontSize: Math.min(minFontSize, prefs.fontSize),
      charWidthRatio,
      keepSizeOnOverflow,
    });
  }, [fitToWidth, containerWidthPx, maxColumns, prefs.fontSize, minFontSize, charWidthRatio, keepSizeOnOverflow]);

  const menu = useMemo(
    () => {
      const found = interactive && prefs.mouseApproval ? detectApprovalMenu(lines, approvalHint) : null;
      return onPickOption ? sendableMenu(raw, found) : found;
    },
    [lines, raw, approvalHint, interactive, prefs.mouseApproval, onPickOption],
  );

  const optionByLine = useMemo(() => {
    const map = new Map<number, ApprovalOption>();
    if (!menu) return map;
    for (const opt of menu.options) {
      map.set(opt.lineIndex, opt);
    }
    return map;
  }, [menu]);

  const activeSelectedIndex = demoInteractive && demoPickedIndex !== null ? demoPickedIndex : (menu?.selectedIndex ?? 0);

  const handleMouseUp = () => {
    if (!prefs.copyOnSelect) return;
    try {
      const text = window.getSelection()?.toString() ?? "";
      if (!text.trim()) return;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(() => onCopiedSelection?.(text)).catch(() => {});
      }
    } catch {
      // Clipboard unavailable
    }
  };

  const layout = terminalSurfaceLayout(wrap);
  const lineStyle = (line: AnsiLine) => {
    if (!wrap) return undefined;
    const indent = hangingIndentColumns(line.text);
    return indent > 0 ? { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` } : undefined;
  };

  const renderSpans = (line: AnsiLine) => {
    if (line.spans.length === 0) return "\u00A0";
    return line.spans.map((span, sIdx) => {
      const css = themedSpanCss(resolveSpanCss(span.style));
      if (!css) return <span key={sIdx}>{span.text}</span>;
      return (
        <span key={sIdx} style={css}>
          {span.text}
        </span>
      );
    });
  };

  const surface = (
    <div
      ref={surfaceRef}
      onMouseUp={handleMouseUp}
      style={fit ? { fontSize: `${fit.fontSize}px` } : undefined}
      data-fit-font-size={fit ? String(fit.fontSize) : undefined}
      data-fit-cols={fit ? String(fit.columns) : undefined}
      data-fit-overflow-x={fit ? (fit.overflowX ? "1" : "0") : undefined}
      data-wrap={wrap ? "1" : undefined}
      className={`term-surface ${layout.surface} select-text ${alignBottom ? "flex min-h-full flex-col justify-end" : ""} ${className}`}
    >
      {lines.map((line, idx) => {
        const opt = optionByLine.get(idx);
        if (opt && menu && (onPickOption || demoInteractive)) {
          const isPicked = opt.optionIndex === activeSelectedIndex;
          const alreadyHasHint = /click hoặc Enter/i.test(line.text);
          const trigger = () => {
            if (disabled || hasTextSelection()) return;
            if (demoInteractive) {
              setDemoPickedIndex(opt.optionIndex);
            }
            if (onPickOption) {
              void onPickOption(raw, opt);
            }
          };

          return (
            <div
              key={idx}
              role="button"
              tabIndex={disabled ? -1 : 0}
              aria-disabled={disabled}
              title={`Click để chọn mục ${opt.number ?? opt.optionIndex + 1} (gửi phím + Enter)`}
              onClick={(e) => {
                if (hasTextSelection()) return;
                e.stopPropagation();
                trigger();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  trigger();
                }
              }}
              className={`term-opt-row group relative -mx-1.5 rounded px-1.5 py-0.5 transition-colors ${wrap && !alreadyHasHint ? "pr-28" : ""} ${
                disabled ? "cursor-wait opacity-65" : "cursor-pointer"
              } ${isPicked ? "term-opt-picked" : "hover:bg-bt-warn/16"}`}
            >
              <span className={`${layout.line} ${wrap ? "block" : ""}`} style={lineStyle(line)}>
                {renderSpans(line)}
              </span>
              {!alreadyHasHint && (
                <span
                  className={`pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 font-sans text-bt-xs ${
                    isPicked ? "text-bt-mute" : "text-bt-mute2 opacity-0 transition-opacity group-hover:opacity-100"
                  }`}
                >
                  {isPicked ? "click hoặc Enter" : "click chọn"}
                </span>
              )}
            </div>
          );
        }

        return (
          <div key={idx} className={layout.line} style={lineStyle(line)}>
            {renderSpans(line)}
          </div>
        );
      })}
    </div>
  );

  if (!fitToWidth) return surface;

  return (
    <div ref={hostRef} className={`${alignBottom ? "min-h-full w-full" : "w-full"} ${wrap ? "min-w-0" : ""}`}>
      {surface}
    </div>
  );
}
