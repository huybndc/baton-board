export const COMPOSER_MAX_LINES = 6;

export interface ComposerHeightInput {
  /** `textarea.scrollHeight` measured at natural height: content plus vertical padding. */
  scrollHeight: number;
  lineHeight: number;
  /** Top plus bottom padding. */
  paddingY: number;
  /** Top plus bottom border. */
  borderY: number;
  /** An empty box stays on one line even when a long placeholder would wrap. */
  empty?: boolean;
  maxLines?: number;
}

export interface ComposerHeightResult {
  /** Border-box height in px. */
  height: number;
  /** True once the content is taller than `maxLines`, so the box scrolls inside. */
  scroll: boolean;
}

export function computeComposerHeight({
  scrollHeight,
  lineHeight,
  paddingY,
  borderY,
  empty = false,
  maxLines = COMPOSER_MAX_LINES,
}: ComposerHeightInput): ComposerHeightResult {
  const min = lineHeight + paddingY + borderY;
  if (empty) return { height: min, scroll: false };
  const max = lineHeight * maxLines + paddingY + borderY;
  const wanted = scrollHeight + borderY;
  return {
    height: Math.min(Math.max(wanted, min), max),
    // scrollHeight is rounded to an integer, so allow 1px of slack under browser zoom.
    scroll: wanted > max + 1,
  };
}
