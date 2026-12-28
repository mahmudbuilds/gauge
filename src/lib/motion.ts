import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

export const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let activeTransition: ViewTransition | null = null;

/**
 * Run a React state update inside a View Transition, so the browser animates
 * between the before and after snapshots. Falls back to a plain update.
 */
function runTransition(kind: "page" | "theme", update: () => void): ViewTransition | null {
  if (!("startViewTransition" in document) || prefersReducedMotion()) {
    update();
    return null;
  }
  const root = document.documentElement;
  root.dataset.vt = kind;
  const transition = document.startViewTransition(() => flushSync(update));
  activeTransition = transition;
  transition.ready.catch(() => {});
  void transition.finished
    .catch(() => {})
    .then(() => {
      // A newer transition may already own the attribute.
      if (activeTransition === transition) delete root.dataset.vt;
    });
  return transition;
}

/** Slide between sections; `direction` is 1 (forward) or -1 (back). */
export function pageTransition(direction: 1 | -1, update: () => void) {
  document.documentElement.style.setProperty("--dir", String(direction));
  runTransition("page", update);
}

/** Reveal the new theme as a circle growing out of the clicked element. */
export function themeTransition(origin: Element, update: () => void) {
  const rect = origin.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  runTransition("theme", update)
    ?.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        {
          duration: 700,
          easing: "cubic-bezier(0.65, 0, 0.2, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => {});
}

/** One delegated listener feeds cursor positions to every `.panel` and `.btn`. */
export function usePointerEffects() {
  useEffect(() => {
    const place = (selector: string, xVar: string, yVar: string) => (event: PointerEvent) => {
      const el = (event.target as Element | null)?.closest?.<HTMLElement>(selector);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      el.style.setProperty(xVar, `${event.clientX - rect.left}px`);
      el.style.setProperty(yVar, `${event.clientY - rect.top}px`);
    };
    const onMove = place(".panel", "--mx", "--my");
    const trackButton = place(".btn", "--bx", "--by");
    const onCross = (event: PointerEvent) => {
      const button = (event.target as Element | null)?.closest?.(".btn");
      // Ignore moves between a button's own children.
      if (button && !button.contains(event.relatedTarget as Node | null)) trackButton(event);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerover", onCross, { passive: true });
    window.addEventListener("pointerout", onCross, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerover", onCross);
      window.removeEventListener("pointerout", onCross);
    };
  }, []);
}

/**
 * FLIP: when `order` changes, children (tagged with `data-id`) glide from
 * their old position to the new one instead of jumping.
 */
export function useFlip<T extends HTMLElement>(order: string) {
  const ref = useRef<T>(null);
  const tops = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    if (!ref.current) return;
    const next = new Map<string, number>();
    const animate = !prefersReducedMotion();
    for (const child of ref.current.children) {
      if (!(child instanceof HTMLElement) || !child.dataset.id) continue;
      const top = child.offsetTop;
      next.set(child.dataset.id, top);
      const previous = tops.current.get(child.dataset.id);
      if (animate && previous !== undefined && previous !== top && Math.abs(previous - top) < 900) {
        child.animate(
          [{ transform: `translateY(${previous - top}px)` }, { transform: "none" }],
          { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
        );
      }
    }
    tops.current = next;
  }, [order]);

  return ref;
}
