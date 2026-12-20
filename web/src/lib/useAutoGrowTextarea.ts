import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { computeComposerHeight } from "./composerHeight";

/**
 * Keeps a textarea as tall as its content, from one line up to `COMPOSER_MAX_LINES`.
 * `mountKey` must change when the element appears or is replaced; `onResize` runs after a height change.
 */
export function useAutoGrowTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  mountKey: unknown,
  onResize?: () => void,
) {
  const heightRef = useRef(0);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const css = window.getComputedStyle(el);
    const px = (v: string) => Number.parseFloat(v) || 0;
    // Collapse first, otherwise scrollHeight never shrinks after text is removed.
    el.style.height = "auto";
    const { height, scroll } = computeComposerHeight({
      scrollHeight: el.scrollHeight,
      lineHeight: px(css.lineHeight),
      paddingY: px(css.paddingTop) + px(css.paddingBottom),
      borderY: px(css.borderTopWidth) + px(css.borderBottomWidth),
      empty: el.value === "",
    });
    el.style.height = `${height}px`;
    el.style.overflowY = scroll ? "auto" : "hidden";
    if (height !== heightRef.current) {
      heightRef.current = height;
      onResizeRef.current?.();
    }
  }, [ref]);

  useLayoutEffect(fit, [fit, value, mountKey]);

  // A narrower or wider box (window resize, phone rotation) rewraps the text.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, fit, mountKey]);
}
