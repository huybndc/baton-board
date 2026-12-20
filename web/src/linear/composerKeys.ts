import type { ChangeEvent, KeyboardEvent } from "react";
import { bulletEnter, bulletInput, handlesEnter } from "../lib/composerList";

export function composerKeys(edit: (text: string) => void, send: () => void) {
  function replace(el: HTMLTextAreaElement, result: {value: string; caret: number}) {
    el.value = result.value;
    el.setSelectionRange(result.caret, result.caret);
    edit(result.value);
  }
  return {
    onChange(e: ChangeEvent<HTMLTextAreaElement>) {
      const el = e.currentTarget;
      const result = bulletInput(el.value, el.selectionStart, el.selectionEnd, (e.nativeEvent as InputEvent).isComposing);
      if (result) replace(el, result);
      else edit(el.value);
    },
    onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (!handlesEnter(e.key, e.shiftKey, e.nativeEvent.isComposing, e.keyCode)) return;
      e.preventDefault();
      if (e.repeat) return;
      const el = e.currentTarget;
      const result = bulletEnter(el.value, el.selectionStart, el.selectionEnd, e.ctrlKey || e.metaKey);
      if (result) replace(el, result);
      else send();
    },
  };
}
