import { useRef } from "react";
import { Download, Upload } from "lucide-react";
import type { SystemOverview } from "../types";
import { Dialog, SheetHeader } from "./dialog";
import { Switch } from "./ui";

export function SettingsSheet({
  overview,
  open,
  onClose,
  onTogglePrompts,
  onExport,
  onImport,
}: {
  overview: SystemOverview;
  open: boolean;
  onClose: () => void;
  onTogglePrompts: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const enforcing = overview.engineStage === "activeWfp";
  const facts: [string, string][] = [
    ["Blocking", enforcing ? "On" : "Off"],
    ["Windows filters", String(overview.activeWfpFilters)],
    ["Metering", overview.meteringStatus === "activeEtw" ? "Per app" : "Whole PC"],
  ];

  return (
    <Dialog open={open} onClose={onClose} label="Settings" variant="sheet">
      <SheetHeader onClose={onClose}>
        <h2 className="text-[26px] leading-tight font-medium tracking-tight">Settings</h2>
      </SheetHeader>

      {overview.promptNewApps !== undefined && (
        <Switch
          checked={overview.promptNewApps}
          onChange={onTogglePrompts}
          className="w-full justify-between !rounded-none border-t border-line px-6 py-5"
        >
          <span>
            <span className="block text-[14.5px] font-medium">Ask about new apps</span>
            <span className="block text-[12.5px] text-mute">
              Show a prompt the first time an app uses the internet.
            </span>
          </span>
        </Switch>
      )}

      <section className="border-t border-line px-6 py-5">
        <h3 className="text-[14.5px] font-medium">Backup</h3>
        <p className="mb-4 text-[12.5px] text-mute">
          Save your rules, caps and budget to a file, or load them from one.
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn btn-sm" onClick={onExport}>
            <Download className="h-3.5 w-3.5" /> Export
          </button>
          <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" /> Import
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Reset so picking the same file again still fires.
              e.target.value = "";
              if (file) onImport(file);
            }}
          />
        </div>
      </section>

      <section className="border-t border-line px-6 py-5">
        <h3 className="mb-3 text-[14.5px] font-medium">Engine</h3>
        <dl className="space-y-1.5 text-[13px]">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between">
              <dt className="text-mute">{label}</dt>
              <dd className="font-mono text-[12.5px]">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-[12.5px] text-mute select-text">{overview.firewallNote}</p>
        {overview.dbPath && (
          <p className="mt-2 font-mono text-[11.5px] break-all text-faint select-text">{overview.dbPath}</p>
        )}
      </section>
    </Dialog>
  );
}
