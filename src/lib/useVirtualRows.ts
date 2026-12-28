import { useLayoutEffect, useRef, useState } from "react";

const OVERSCAN = 5;

/** Which fixed-height rows are on screen, tracked against the scrolling <main>. */
export function useVirtualRows(count: number, rowHeight: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 16 });

  useLayoutEffect(() => {
    const list = ref.current;
    const scroller = list?.closest("main");
    if (!list || !scroller) return;
    const measure = () => {
      const top = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
      const end = Math.max(0, Math.ceil((top + scroller.clientHeight) / rowHeight) + OVERSCAN);
      setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [count, rowHeight]);

  return { ref, start: Math.min(range.start, count), end: Math.min(range.end, count) };
}
