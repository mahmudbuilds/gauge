import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, BatteryMedium, ChevronDown, Volume2, Wifi } from "lucide-react";
import type { SystemOverview } from "../types";
import { Dial, LogoGauge } from "./instruments";
import { NumberField, Switch } from "./ui";

export interface SetupChoices {
  monthlyGb: number;
  hotspot: boolean;
  tellMe: boolean;
  closeToTray: boolean;
}

const PLANS = [10, 20, 50, 100, 200];
const STEPS = 4;

/** A month's data spread over 30 days, rounded up to the nearest half GB. */
export const dailyShare = (monthlyGb: number) => Math.max(0.5, Math.ceil((monthlyGb / 30) * 2) / 2);

/** First-run setup. Nothing is saved until the last step. */
export function Onboarding({
  overview,
  busy,
  error,
  onFinish,
  onSkip,
}: {
  overview: SystemOverview;
  busy: boolean;
  error: string | null;
  onFinish: (choices: SetupChoices, elevate: boolean) => void;
  onSkip: () => void;
}) {
  const [step, setStep] = useState(0);
  const [choices, setChoices] = useState<SetupChoices>({
    monthlyGb: overview.budget.monthlyCapGb,
    hotspot: false,
    tellMe: true,
    closeToTray: overview.closeToTray ?? true,
  });
  const update = (patch: Partial<SetupChoices>) => setChoices((prev) => ({ ...prev, ...patch }));
  // An unchanged plan keeps the daily limit that's already set.
  const perDay =
    choices.monthlyGb === overview.budget.monthlyCapGb
      ? overview.budget.dailyCapGb
      : dailyShare(choices.monthlyGb);
  const elevated = overview.engineStage === "activeWfp";
  const last = step === STEPS - 1;

  // Announce each new step, and keep Tab starting from its top.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [step]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (last) onFinish(choices, !elevated);
    else setStep(step + 1);
  };

  const heading = (text: string) => (
    <h1
      ref={headingRef}
      tabIndex={-1}
      className="text-[42px] leading-[1.05] font-medium tracking-[-0.04em] text-balance outline-none"
    >
      {text}
    </h1>
  );

  const steps: { art: ReactNode; body: ReactNode }[] = [
    {
      art: <WelcomeDial />,
      body: (
        <>
          {heading("See what's using your internet")}
          <Lead>
            Gauge shows how much data each app uses, and lets you switch the internet off for any of
            them. Setup takes a minute.
          </Lead>
        </>
      ),
    },
    {
      art: (
        <div className="panel w-full max-w-[340px] px-6 py-3">
          <NumberField
            label="Data each month"
            unit="GB"
            value={choices.monthlyGb}
            step={5}
            min={1}
            onChange={(monthlyGb) => update({ monthlyGb })}
          />
          <div className="flex flex-wrap gap-1.5 border-t border-line py-4">
            {PLANS.map((gb) => (
              <button
                key={gb}
                type="button"
                aria-label={`${gb} GB`}
                aria-pressed={choices.monthlyGb === gb}
                className={`btn btn-sm ${choices.monthlyGb === gb ? "btn-solid" : ""}`}
                onClick={() => update({ monthlyGb: gb })}
              >
                {gb}
              </button>
            ))}
          </div>
        </div>
      ),
      body: (
        <>
          {heading("How much data do you have?")}
          <Lead>
            That's {perDay} GB a day. Gauge warns you at{" "}
            {overview.budget.warnAtPercent}%. Not sure? Leave it as it is and change it later in
            Limits.
          </Lead>
          <Option
            checked={choices.hotspot}
            onChange={() => update({ hotspot: !choices.hotspot })}
            title="I often use a phone hotspot"
            detail="Turns the internet off for cloud sync and game launchers found on this PC."
          />
        </>
      ),
    },
    {
      art: <TrayPicture />,
      body: (
        <>
          {heading("Gauge lives next to the clock")}
          <Lead>
            Click the arrow on your taskbar to find it. Your blocks and limits only work while Gauge
            is running.
          </Lead>
          <Option
            checked={choices.closeToTray}
            onChange={() => update({ closeToTray: !choices.closeToTray })}
            title="Keep running when I close the window"
            detail="Right-click the icon to quit."
          />
          <Option
            checked={choices.tellMe}
            onChange={() => update({ tellMe: !choices.tellMe })}
            title="Tell me about new apps"
            detail="Get a notification the first time an app uses the internet."
          />
        </>
      ),
    },
    {
      art: <Permissions elevated={elevated} />,
      body: elevated ? (
        <>
          {heading("You're all set")}
          <Lead>Gauge has the permission it needs, and is measuring your apps now.</Lead>
        </>
      ) : (
        <>
          {heading("One permission to go")}
          <Lead>
            Windows only lets administrators block apps and measure each one's data. Gauge will
            restart, and Windows will ask you to confirm.
          </Lead>
        </>
      ),
    },
  ];

  return (
    <form onSubmit={submit} className="flex h-screen flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between px-8 py-6">
        <div className="flex items-center gap-2.5">
          <LogoGauge bps={overview.rateDownBps + overview.rateUpBps} />
          <span className="text-[17px] font-semibold tracking-[-0.03em]">Gauge</span>
        </div>
        <button type="button" className="btn btn-sm" onClick={onSkip} disabled={busy}>
          Skip setup
        </button>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div
          key={step}
          className="step-in mx-auto grid min-h-full max-w-[960px] grid-cols-2 items-center gap-14 px-10 py-6"
        >
          <div className="max-w-[420px]">{steps[step].body}</div>
          <div className="flex justify-center">{steps[step].art}</div>
        </div>
      </main>

      {error && (
        <p role="alert" className="mx-8 rounded-2xl bg-ink px-5 py-3 text-[13px] text-bg select-text">
          {error}
        </p>
      )}

      <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center px-8 py-6">
        <div>
          {step > 0 && (
            <button type="button" className="btn" onClick={() => setStep(step - 1)} disabled={busy}>
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
          )}
        </div>
        <div className="flex gap-1.5" role="img" aria-label={`Step ${step + 1} of ${STEPS}`}>
          {Array.from({ length: STEPS }, (_, i) => (
            <span
              key={i}
              className={`h-4 w-[2px] rounded-full transition-colors duration-300 ${
                i <= step ? "bg-ink" : "bg-line-strong"
              }`}
            />
          ))}
        </div>
        <div className="flex justify-end gap-2">
          {last && !elevated && (
            <button type="button" className="btn" disabled={busy} onClick={() => onFinish(choices, false)}>
              Not now
            </button>
          )}
          <button type="submit" className="btn btn-solid" disabled={busy}>
            {!last
              ? "Continue"
              : elevated
                ? "Open Gauge"
                : busy
                  ? "Waiting for Windows…"
                  : "Restart as Administrator"}
          </button>
        </div>
      </footer>
    </form>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="mt-5 mb-7 text-[15px] leading-relaxed text-mute">{children}</p>;
}

function Option({
  checked,
  onChange,
  title,
  detail,
}: {
  checked: boolean;
  onChange: () => void;
  title: string;
  detail: string;
}) {
  return (
    <Switch
      checked={checked}
      onChange={onChange}
      className="w-full justify-between gap-6 !rounded-none border-t border-line py-4"
    >
      <span>
        <span className="block text-[14.5px] font-medium">{title}</span>
        <span className="block text-[12.5px] text-mute">{detail}</span>
      </span>
    </Switch>
  );
}

/** The app's own dial, sweeping up to a sample value. */
function WelcomeDial() {
  const [pct, setPct] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setPct(64), 250);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="w-[320px]" aria-hidden="true">
      <Dial pct={pct} warnAt={80}>
        <LogoGauge bps={pct > 0 ? 4_000_000 : 0} />
      </Dial>
    </div>
  );
}

/** Where to look: the overflow panel Windows opens from the taskbar arrow. */
function TrayPicture() {
  return (
    <div className="w-[320px]" aria-hidden="true">
      <div className="mx-auto grid w-[216px] grid-cols-4 gap-2 rounded-2xl border border-line-strong bg-surface p-4">
        {Array.from({ length: 12 }, (_, i) => (
          <span key={i} className="grid h-10 place-items-center">
            {i === 6 ? (
              <span className="tray-ping relative grid place-items-center rounded-full">
                <LogoGauge bps={200_000} />
              </span>
            ) : (
              <span className="h-5 w-5 rounded-md bg-raised" />
            )}
          </span>
        ))}
      </div>
      <div className="mt-3 flex h-12 items-center justify-end gap-3.5 rounded-xl border border-line bg-surface px-4 text-mute">
        <span className="mr-auto flex gap-2">
          <span className="h-5 w-5 rounded-md bg-raised" />
          <span className="h-5 w-5 rounded-md bg-raised" />
        </span>
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-raised text-ink">
          <ChevronDown className="h-4 w-4 rotate-180" />
        </span>
        <Wifi className="h-4 w-4" />
        <Volume2 className="h-4 w-4" />
        <BatteryMedium className="h-4 w-4" />
        <Clock />
      </div>
    </div>
  );
}

function Clock() {
  const now = new Date();
  return (
    <span className="text-right text-[11px] leading-tight tabular-nums">
      {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      <br />
      {now.toLocaleDateString()}
    </span>
  );
}

function Permissions({ elevated }: { elevated: boolean }) {
  const rows: [string, boolean][] = [
    ["See running apps", true],
    ["Show your live speed", true],
    ["Measure each app's data", elevated],
    ["Block apps", elevated],
  ];
  return (
    <ul className="panel w-full max-w-[340px] divide-y divide-line px-6 py-2">
      {rows.map(([label, ready]) => (
        <li key={label} className="flex items-center justify-between py-4 text-[14px]">
          <span className={ready ? "" : "text-mute"}>{label}</span>
          <span
            className={`rounded-[5px] border px-1.5 text-[11.5px] font-medium ${
              ready ? "border-ink bg-ink text-bg" : "border-line-strong text-mute"
            }`}
          >
            {ready ? "Ready" : "Needs permission"}
          </span>
        </li>
      ))}
    </ul>
  );
}
