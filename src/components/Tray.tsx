import { X } from "lucide-react";
import { formatBytes } from "../api";
import type { PendingAppPrompt, RuleAction } from "../types";
import { AppIcon } from "./ui";

export interface Toast {
  id: number;
  text: string;
  undo?: () => void;
}

/** Bottom-right stack: "new app" questions above short-lived confirmations. */
export function Tray({
  prompts,
  toasts,
  onResolve,
  onDismissToast,
}: {
  prompts: PendingAppPrompt[];
  toasts: Toast[];
  onResolve: (appId: string, action: RuleAction) => void;
  onDismissToast: (id: number) => void;
}) {
  const [prompt] = prompts;
  return (
    <div className="pointer-events-none fixed right-5 bottom-16 z-20 flex w-[340px] flex-col gap-2.5">
      {prompt && (
        <section
          key={prompt.appId}
          aria-label="New app"
          className="toast-in pointer-events-auto rounded-[18px] border border-line-strong bg-surface p-5 shadow-[0_24px_60px_rgb(0_0_0/0.35)]"
        >
          <div className="flex items-center gap-3">
            <AppIcon app={{ id: prompt.appId, name: prompt.name, isRunning: true, effectiveAllowed: true }} />
            <div className="min-w-0 flex-1" aria-live="polite">
              <h2 className="truncate text-[15px] font-medium">{prompt.name}</h2>
              <p className="truncate text-[12px] text-mute" title={prompt.exePath}>
                New app, {formatBytes(prompt.bytesObserved)} used so far
              </p>
            </div>
            {prompts.length > 1 && (
              <span className="shrink-0 font-mono text-[12px] text-faint">+{prompts.length - 1}</span>
            )}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            <button type="button" className="btn btn-sm" onClick={() => onResolve(prompt.appId, "inherit")}>
              Not now
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onResolve(prompt.appId, "block")}>
              Block
            </button>
            <button type="button" className="btn btn-solid btn-sm" onClick={() => onResolve(prompt.appId, "allow")}>
              Keep online
            </button>
          </div>
        </section>
      )}
      <div role="status" className="flex flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="toast-in pointer-events-auto flex min-h-11 items-center gap-3 rounded-2xl bg-ink py-2 pr-3 pl-4 text-[13px] text-bg"
          >
            <span className="min-w-0 flex-1">{toast.text}</span>
            {toast.undo && (
              <button
                type="button"
                className="rounded-full px-2 py-0.5 font-semibold underline underline-offset-3"
                onClick={() => {
                  onDismissToast(toast.id);
                  toast.undo?.();
                }}
              >
                Undo
              </button>
            )}
            <button type="button" aria-label="Dismiss" onClick={() => onDismissToast(toast.id)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
