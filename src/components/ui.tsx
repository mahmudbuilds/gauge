import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { formatSpeed } from "../api";
import type { IconMap } from "../lib/useAppIcons";
import type { AppEntry, RuleAction } from "../types";

/** Stagger index for the `rise` entrance animation. */
export const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

export function percentOf(used: number, cap: number): number {
  return cap > 0 ? (used / cap) * 100 : 0;
}

export function formatPercent(pct: number): string {
  return pct > 0 && pct < 10 ? pct.toFixed(1) : String(Math.round(pct));
}

/** Text whose digits roll like an odometer when the value changes. */
export function Roll({ value, className = "" }: { value: string; className?: string }) {
  const chars = [...value];
  return (
    <span className={`roll ${className}`}>
      <span className="sr-only">{value}</span>
      {chars.map((char, i) => {
        // Key from the right so the ones column stays put as numbers grow.
        const key = chars.length - i;
        const digit = char >= "0" && char <= "9" ? Number(char) : null;
        return (
          <span key={key} className="roll-cell" aria-hidden="true">
            {digit === null ? (
              char
            ) : (
              <span className="roll-col" style={{ transform: `translateY(${-digit * 10}%)` }}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <span key={n}>{n}</span>
                ))}
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

type PillTone = "invert" | "solid" | "soft" | "hatch";

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  tone = "invert",
  nav = false,
  className = "",
  itemClassName = "h-8 px-4 text-[13px]",
}: {
  label: string;
  options: readonly { key: T; label: ReactNode }[];
  value: T;
  onChange: (next: T) => void;
  tone?: PillTone;
  nav?: boolean;
  className?: string;
  itemClassName?: string;
}) {
  const index = options.findIndex((option) => option.key === value);
  const Root = nav ? "nav" : "div";
  return (
    <Root className={`seg ${className}`} role={nav ? undefined : "group"} aria-label={label}>
      <span
        className={`seg-pill ${tone === "hatch" ? "hatch" : ""}`}
        data-tone={tone}
        style={{
          width: `calc((100% - 6px) / ${options.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            data-active={active}
            aria-pressed={nav ? undefined : active}
            aria-current={nav && active ? "page" : undefined}
            onClick={() => onChange(option.key)}
            className={itemClassName}
          >
            {option.label}
          </button>
        );
      })}
    </Root>
  );
}

const RULE_OPTIONS = [
  { key: "inherit", label: "Auto" },
  { key: "allow", label: "Allow" },
  { key: "block", label: "Block" },
] as const;

const RULE_TONES: Record<RuleAction, PillTone> = {
  inherit: "soft",
  allow: "solid",
  block: "hatch",
};

export function RuleSwitch({
  app,
  onChange,
  large = false,
}: {
  app: AppEntry;
  onChange: (id: string, next: RuleAction) => void;
  large?: boolean;
}) {
  return (
    <Segmented
      label={`Rule for ${app.name}`}
      options={RULE_OPTIONS}
      value={app.rule}
      onChange={(next) => onChange(app.id, next)}
      tone={RULE_TONES[app.rule]}
      itemClassName={large ? "h-9 text-[13.5px]" : "h-7 px-3 text-[12px]"}
    />
  );
}

export function Switch({
  checked,
  onChange,
  children,
  className = "",
  disabled = false,
}: {
  checked: boolean;
  onChange: () => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className={`flex items-center gap-3 rounded-2xl text-left ${className}`}
    >
      {children}
      <span className="switch-track" />
    </button>
  );
}

export const IconContext = createContext<IconMap>(new Map());

/**
 * The app's real icon, or its initial when Windows has none. Icons sit in
 * greyscale and show their colours on hover (see `.app-icon` in index.css).
 */
export function AppIcon({
  app,
  large = false,
  small = false,
}: {
  app: Pick<AppEntry, "id" | "name" | "isRunning" | "effectiveAllowed">;
  large?: boolean;
  small?: boolean;
}) {
  const src = useContext(IconContext).get(app.id);
  const size = large
    ? "h-14 w-14 rounded-[15px] text-[22px]"
    : small
      ? "h-7 w-7 rounded-lg text-[12px]"
      : "h-9 w-9 rounded-[10px] text-[14px]";
  const tone = !app.effectiveAllowed
    ? "hatch border-line-strong text-mute"
    : app.isRunning
      ? "border-transparent bg-raised text-ink"
      : "border-dashed border-line-strong text-faint";
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center border font-semibold uppercase transition-colors duration-300 ${size} ${tone}`}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          data-dim={!app.effectiveAllowed || !app.isRunning}
          className={`app-icon ${large ? "h-8 w-8" : small ? "h-[18px] w-[18px]" : "h-6 w-6"}`}
        />
      ) : (
        app.name.charAt(0)
      )}
    </span>
  );
}

export function AppTags({ app }: { app: AppEntry }) {
  const capBlocked = !app.effectiveAllowed && app.capExceeded && app.rule === "inherit";
  if (app.effectiveAllowed && !app.capExceeded) return null;
  return (
    <span
      className={`swap shrink-0 rounded-[5px] border px-1.5 text-[11px] font-medium ${
        app.effectiveAllowed ? "border-ink bg-ink text-bg" : "border-line-strong text-ink"
      }`}
    >
      {app.effectiveAllowed ? "Over cap" : capBlocked ? "Blocked by cap" : "Blocked"}
    </span>
  );
}

/** Icon, name (struck through when blocked) and a detail line. Opens the app's details. */
export function AppIdentity({
  app,
  detail,
  onOpen,
}: {
  app: AppEntry;
  detail: string;
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(app.id)}
      aria-label={`Details for ${app.name}`}
      className="flex min-w-0 items-center gap-3 rounded-lg text-left"
    >
      <AppIcon app={app} />
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span className="strike truncate text-[14px] font-medium" data-on={!app.effectiveAllowed}>
            {app.name}
          </span>
          {app.processCount > 1 && (
            <span
              className="shrink-0 font-mono text-[11px] text-faint"
              title={`${app.processCount} processes`}
            >
              ×{app.processCount}
            </span>
          )}
          <AppTags app={app} />
          {!app.isRunning && <span className="shrink-0 text-[11px] text-faint">Not running</span>}
        </span>
        <span className="block truncate text-[12px] text-faint" title={app.exePath}>
          {detail}
        </span>
      </span>
    </button>
  );
}

export function LiveRate({ app }: { app: AppEntry }) {
  if (app.rateDownBps <= 0 && app.rateUpBps <= 0) {
    return <span className="text-[12px] text-faint">Idle</span>;
  }
  return (
    <div className="flex items-center gap-2.5">
      <span className="eq flex h-3.5 items-end gap-[2px]" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <div className="font-mono text-[11.5px] leading-[1.45] whitespace-nowrap">
        <div>↓ {formatSpeed(app.rateDownBps)}</div>
        <div className="text-mute">↑ {formatSpeed(app.rateUpBps)}</div>
      </div>
    </div>
  );
}

/** A row of ticks that fills left to right. */
export function TickBar({ pct, count = 48 }: { pct: number; count?: number }) {
  const lit = pct > 0 ? Math.max(1, Math.round((Math.min(pct, 100) / 100) * count)) : 0;
  return (
    <div className="flex h-4 items-stretch justify-between" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className={`w-[2px] rounded-full transition-colors duration-300 ${
            i < lit ? "bg-ink" : "bg-line-strong"
          }`}
          style={{ transitionDelay: `${i * 8}ms` }}
        />
      ))}
    </div>
  );
}

export function NumberField({
  label,
  unit,
  value,
  step,
  min,
  max = Number.POSITIVE_INFINITY,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  step: number;
  min: number;
  max?: number;
  onChange: (next: number) => void;
}) {
  // Keep raw text while typing, so clearing the field doesn't snap to `min`.
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);

  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const nudge = (delta: number) => onChange(clamp(Math.round((value + delta) * 100) / 100));

  return (
    <div className="flex items-center justify-between gap-3 py-3.5">
      <label className="min-w-0 flex-1">
        <span className="block text-[12.5px] text-mute">{label}</span>
        <span className="flex items-baseline gap-1.5">
          <input
            type="number"
            min={min}
            max={Number.isFinite(max) ? max : undefined}
            step="any"
            value={text}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => {
              setText(e.target.value);
              const parsed = Number.parseFloat(e.target.value);
              if (Number.isFinite(parsed)) onChange(clamp(parsed));
            }}
            className="max-w-[7ch] min-w-[1ch] [field-sizing:content] border-b border-transparent bg-transparent text-[28px] font-medium tracking-tight tabular-nums outline-none transition-colors hover:border-line-strong focus:border-ink"
          />
          <span className="text-[13px] text-faint">{unit}</span>
        </span>
      </label>
      <div className="flex gap-1.5">
        <button
          type="button"
          className="btn btn-icon"
          aria-label={`Decrease ${label.toLowerCase()}`}
          disabled={value <= min}
          onClick={() => nudge(-step)}
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          className="btn btn-icon"
          aria-label={`Increase ${label.toLowerCase()}`}
          disabled={value >= max}
          onClick={() => nudge(step)}
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
