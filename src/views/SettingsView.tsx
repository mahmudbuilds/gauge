import { useRef, useState, type ReactNode } from "react";
import { Download, RotateCcw, Upload } from "lucide-react";
import type { Theme } from "../App";
import { Segmented, Switch, stagger } from "../components/ui";
import type { SystemOverview } from "../types";

export type NewAppPolicy = "allow" | "tell" | "block";

const POLICIES: { key: NewAppPolicy; title: string; detail: string }[] = [
  { key: "allow", title: "Let it connect", detail: "You can still turn it off in Apps." },
  { key: "tell", title: "Let it connect and tell me", detail: "Gauge asks if you want to keep it online." },
  { key: "block", title: "Block it until I allow it", detail: "Strict. Also covers every app you haven't allowed yet." },
];

const THEMES = [
  { key: "dark", label: "Black" },
  { key: "light", label: "White" },
] as const;

export function policyOf(overview: SystemOverview): NewAppPolicy {
  if (overview.firewallMode === "blockByDefault") return "block";
  return overview.promptNewApps ? "tell" : "allow";
}

export function SettingsView({
  overview,
  theme,
  undecidedRunning,
  onToggleProtection,
  onPolicyChange,
  onToggleTray,
  onThemeChange,
  onExport,
  onImport,
  onShowSetup,
  onReset,
  onQuit,
}: {
  overview: SystemOverview;
  theme: Theme;
  /** Running apps with no rule of their own: the ones strict mode would cut off. */
  undecidedRunning: number;
  onToggleProtection: () => void;
  onPolicyChange: (policy: NewAppPolicy) => void;
  onToggleTray: () => void;
  onThemeChange: (theme: Theme) => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onShowSetup: () => void;
  onReset: () => void;
  onQuit: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState<"block" | "reset" | null>(null);
  const policy = policyOf(overview);
  const enforcing = overview.engineStage === "activeWfp";

  const choosePolicy = (next: NewAppPolicy) => {
    if (next === policy) return setConfirm(null);
    if (next === "block") return setConfirm("block");
    setConfirm(null);
    onPolicyChange(next);
  };

  return (
    <div className="mx-auto max-w-[760px]">
      <h1 className="rise mb-8 text-[44px] leading-none font-medium tracking-[-0.04em]">Settings</h1>

      <Group title="Protection" index={1}>
        <Switch checked={overview.firewallEnabled} onChange={onToggleProtection} className={ROW}>
          <Label
            title="Block apps I've turned off"
            detail={
              enforcing
                ? "Turn this off to let everything connect for a while. Your choices are kept."
                : "Your choices are saved, but nothing is blocked until Gauge runs as Administrator."
            }
          />
        </Switch>

        <fieldset className="px-5 py-4">
          <legend className="float-left mb-2 text-[14.5px] font-medium">When a new app wants the internet</legend>
          <div className="clear-both">
            {POLICIES.map((option) => (
              <label key={option.key} className="flex items-center gap-3 rounded-xl py-2">
                <input
                  type="radio"
                  name="new-apps"
                  className="radio"
                  checked={(confirm === "block" ? "block" : policy) === option.key}
                  onChange={() => choosePolicy(option.key)}
                />
                <Label title={option.title} detail={option.detail} />
              </label>
            ))}
          </div>
          {confirm === "block" && (
            <Confirm
              text={`This cuts off ${undecidedRunning} running ${
                undecidedRunning === 1 ? "app" : "apps"
              } right away, including parts of Windows. Websites may stop loading until you allow your browser and Windows Service Host.`}
              action="Block them"
              onCancel={() => setConfirm(null)}
              onConfirm={() => {
                setConfirm(null);
                onPolicyChange("block");
              }}
            />
          )}
        </fieldset>
      </Group>

      <Group title="Window" index={2}>
        {overview.closeToTray !== undefined && (
          <Switch checked={overview.closeToTray} onChange={onToggleTray} className={ROW}>
            <Label
              title="Keep running when I close the window"
              detail="Gauge stays next to the clock. If it quits, blocking and measuring stop."
            />
          </Switch>
        )}
        <Row title="Theme">
          <Segmented label="Theme" options={THEMES} value={theme} onChange={onThemeChange} itemClassName="h-7 px-4 text-[12.5px]" />
        </Row>
      </Group>

      <Group title="Your data" index={3}>
        <Row title="Backup" detail="Save your app choices and limits to a file, or load them from one.">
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
        </Row>
        <div>
          <Row
            title="Emergency reset"
            detail="Internet not working? This turns protection off and clears every app choice."
          >
            <button type="button" className="btn btn-sm" onClick={() => setConfirm("reset")}>
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </Row>
          {confirm === "reset" && (
            <div className="px-5 pb-4">
              <Confirm
                text="Every app you've blocked or allowed goes back to normal. Limits and history are kept."
                action="Reset now"
                onCancel={() => setConfirm(null)}
                onConfirm={() => {
                  setConfirm(null);
                  onReset();
                }}
              />
            </div>
          )}
        </div>
      </Group>

      <Group title="About" index={4}>
        <Row title="Setup" detail="Go through the first-run steps again.">
          <button type="button" className="btn btn-sm" onClick={onShowSetup}>
            Show setup
          </button>
        </Row>
        <Row title="Quit Gauge" detail="Blocking and measuring stop until you open it again.">
          <button type="button" className="btn btn-sm" onClick={onQuit}>
            Quit
          </button>
        </Row>
        <div className="space-y-1 px-5 py-4 text-[12.5px] text-mute select-text">
          <p>{overview.firewallNote}</p>
          <p>{overview.meteringNote}</p>
          {overview.dbPath && <p className="font-mono text-[11.5px] break-all text-faint">{overview.dbPath}</p>}
        </div>
      </Group>
    </div>
  );
}

const ROW = "w-full justify-between gap-6 !rounded-none px-5 py-4";

function Group({ title, index, children }: { title: string; index: number; children: ReactNode }) {
  return (
    <section className="rise mb-8" style={stagger(index)}>
      <h2 className="mb-3 px-1 text-[20px] font-medium tracking-tight">{title}</h2>
      <div className="panel divide-y divide-line overflow-hidden">{children}</div>
    </section>
  );
}

function Label({ title, detail }: { title: string; detail?: string }) {
  return (
    <span className="min-w-0">
      <span className="block text-[14.5px] font-medium">{title}</span>
      {detail && <span className="block text-[12.5px] text-mute">{detail}</span>}
    </span>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-4">
      <Label title={title} detail={detail} />
      <div className="flex shrink-0 gap-2">{children}</div>
    </div>
  );
}

function Confirm({
  text,
  action,
  onConfirm,
  onCancel,
}: {
  text: string;
  action: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="alert" className="swap mt-2 flex items-center gap-4 rounded-2xl border border-ink px-4 py-3">
      <p className="min-w-0 flex-1 text-[13px]">{text}</p>
      <button type="button" className="btn btn-sm" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" className="btn btn-solid btn-sm" onClick={onConfirm}>
        {action}
      </button>
    </div>
  );
}
