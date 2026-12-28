import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

export const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let activeReveal: ViewTransition | null = null;

/** Entrance choreography plays once, when the window opens. Navigation stays instant. */
export const isIntro = () => document.documentElement.dataset.intro !== undefined;

/** Reveal the new theme as a circle growing out of the clicked element. */
export function themeTransition(origin: Element, update: () => void) {
  const rect = origin.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  if (!("startViewTransition" in document) || prefersReducedMotion()) {
    update();
    return;
  }
  const root = document.documentElement;
  root.dataset.vt = "theme";
  const transition = document.startViewTransition(() => flushSync(update));
  activeReveal = transition;
  void transition.finished
    .catch(() => {})
    .then(() => {
      // A newer reveal may already own the attribute.
      if (activeReveal === transition) delete root.dataset.vt;
    });
  transition.ready
    .then(() => {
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

function place(el: HTMLElement, event: PointerEvent, xVar: string, yVar: string) {
  const rect = el.getBoundingClientRect();
  el.style.setProperty(xVar, `${event.clientX - rect.left}px`);
  el.style.setProperty(yVar, `${event.clientY - rect.top}px`);
}

/** Feeds cursor positions to `.panel-glow` and `.btn`, at most once per frame. */
export function usePointerEffects() {
  useEffect(() => {
    const closest = (target: EventTarget | null, selector: string) =>
      target instanceof Element ? target.closest<HTMLElement>(selector) : null;

    let frame = 0;
    let latest: PointerEvent | null = null;
    const onMove = (event: PointerEvent) => {
      latest = event;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const panel = latest && closest(latest.target, ".panel-glow");
        if (panel && latest) place(panel, latest, "--mx", "--my");
      });
    };
    const onCross = (event: PointerEvent) => {
      const button = closest(event.target, ".btn");
      // Ignore moves between a button's own children.
      if (button && !button.contains(event.relatedTarget as Node | null)) {
        place(button, event, "--bx", "--by");
      }
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerover", onCross, { passive: true });
    window.addEventListener("pointerout", onCross, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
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
