import { useEffect, useRef, useState } from "react";
import { gaugeApi } from "../api";
import type { AppEntry } from "../types";

export type IconMap = ReadonlyMap<string, string>;

/** Small batches, so the first icons land quickly and Rust is never tied up for long. */
const BATCH = 24;

/**
 * Loads each app's real .exe icon once. Apps Windows has no icon for are left
 * out of the map, and the UI falls back to a monogram.
 */
export function useAppIcons(apps: AppEntry[]): IconMap {
  const [icons, setIcons] = useState<IconMap>(() => new Map());
  const requested = useRef(new Set<string>());
  const unavailable = useRef(false);
  const ids = apps.map((app) => app.id).join("\n");

  useEffect(() => {
    if (unavailable.current || ids === "") return;
    const missing = ids.split("\n").filter((id) => !requested.current.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => requested.current.add(id));

    void (async () => {
      for (let i = 0; i < missing.length; i += BATCH) {
        try {
          const found = Object.entries(await gaugeApi.getAppIcons(missing.slice(i, i + BATCH)));
          if (found.length > 0) setIcons((prev) => new Map([...prev, ...found]));
        } catch {
          // Older engine without icon support: monograms for the whole session.
          unavailable.current = true;
          return;
        }
      }
    })();
  }, [ids]);

  return icons;
}
