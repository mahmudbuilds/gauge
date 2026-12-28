import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** A callback whose identity never changes but always runs the latest closure. */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}

/** Browser shortcuts that make no sense in a desktop window. */
const BROWSER_CTRL_KEYS = new Set(["r", "p", "g", "j", "u", "s", "o", "h"]);
const BROWSER_KEYS = new Set(["F3", "F5", "F7"]);

/**
 * Makes the WebView behave like a native window: no browser context menu,
 * reload, print or find-in-page, plus the app's own shortcuts.
 * `shortcuts` maps a lowercase key pressed with Ctrl to an action.
 */
export function useNativeWindow(shortcuts: Record<string, () => void>) {
  const onKey = useStable((event: KeyboardEvent) => {
    if (BROWSER_KEYS.has(event.key)) return event.preventDefault();
    if (!event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (shortcuts[key]) {
      event.preventDefault();
      if (!event.repeat) shortcuts[key]();
    } else if (BROWSER_CTRL_KEYS.has(key)) {
      event.preventDefault();
    }
  });

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      // Keep the menu where it's useful: text fields and selected text.
      const editable = event.target instanceof Element && event.target.closest("input");
      if (!editable && !window.getSelection()?.toString()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, [onKey]);
}
