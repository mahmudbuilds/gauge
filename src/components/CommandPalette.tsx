import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Search } from "lucide-react";
import { formatBytes } from "../api";
import type { AppEntry } from "../types";
import { Dialog } from "./dialog";
import { AppIcon } from "./ui";

export interface Command {
  id: string;
  label: string;
  run: () => void;
}

const MAX_APPS = 7;

export function CommandPalette({
  open,
  onClose,
  commands,
  apps,
  onOpenApp,
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  apps: AppEntry[];
  onOpenApp: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
    }
  }, [open]);

  const items = useMemo(() => {
    if (!open) return [];
    const needle = query.trim().toLowerCase();
    const matchedCommands = commands
      .filter((command) => command.label.toLowerCase().includes(needle))
      .map((command) => ({ id: command.id, label: command.label, app: null, run: command.run }));
    const matchedApps = apps
      .filter((app) => `${app.name} ${app.exeName}`.toLowerCase().includes(needle))
      .slice(0, MAX_APPS)
      .map((app) => ({ id: app.id, label: app.name, app, run: () => onOpenApp(app.id) }));
    // With a query you're usually after an app; without one, after an action.
    return needle ? [...matchedApps, ...matchedCommands] : [...matchedCommands, ...matchedApps];
  }, [open, query, commands, apps, onOpenApp]);

  const active = Math.min(cursor, items.length - 1);
  const move = (next: number) => {
    setCursor(next);
    listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };
  const choose = (index: number) => {
    const item = items[index];
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <Dialog open={open} onClose={onClose} label="Command bar" variant="palette">
      <div className="flex items-center gap-3 border-b border-line px-5">
        <Search className="h-4 w-4 shrink-0 text-mute" />
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={active >= 0 ? `palette-${active}` : undefined}
          aria-label="Search apps and actions"
          placeholder="Find an app or action"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (items.length === 0) return;
              const step = e.key === "ArrowDown" ? 1 : -1;
              move((active + step + items.length) % items.length);
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(active);
            }
          }}
          className="h-14 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-faint"
        />
      </div>
      <ul ref={listRef} id="palette-list" role="listbox" aria-label="Results" className="max-h-[380px] overflow-y-auto p-2">
        {items.map((item, i) => (
          <li
            key={item.id}
            id={`palette-${i}`}
            role="option"
            aria-selected={i === active}
            onPointerMove={() => i !== active && setCursor(i)}
            onClick={() => choose(i)}
            className={`flex h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-[14px] ${
              i === active ? "bg-ink text-bg" : ""
            }`}
          >
            {item.app && <AppIcon app={item.app} small />}
            <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
            {item.app && (
              <span className="font-mono text-[12px] opacity-65">
                {formatBytes(item.app.downloadBytesToday + item.app.uploadBytesToday)}
              </span>
            )}
            {i === active && <CornerDownLeft className="h-3.5 w-3.5 shrink-0" />}
          </li>
        ))}
        {items.length === 0 && <li className="px-3 py-8 text-center text-mute">Nothing matches “{query}”.</li>}
      </ul>
    </Dialog>
  );
}
