import { Activity, useRef, type ReactNode } from "react";

/**
 * Keeps a view mounted while hidden, so switching to it is a display change
 * rather than a rebuild. While hidden it holds its last children, so the
 * one-second ticks cost it nothing.
 */
export function KeepAlive({ active, children }: { active: boolean; children: ReactNode }) {
  const last = useRef(children);
  if (active) last.current = children;
  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <div className="view">{last.current}</div>
    </Activity>
  );
}
