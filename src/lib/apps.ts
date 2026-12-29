import type { AppEntry, RuleAction, SystemOverview } from "../types";

const WINDOWS_PATHS = [
  /^[a-z]:\\windows\\/,
  /\\windowsapps\\microsoft(windows|\.windows)/,
  /\\microsoft\\windows defender\\/,
  /\\microsoft\\edgewebview\\/,
];

/** Part of Windows rather than something the user installed. */
export const isWindowsApp = (app: Pick<AppEntry, "id">) =>
  WINDOWS_PATHS.some((path) => path.test(app.id));

export const usedToday = (app: AppEntry) => app.downloadBytesToday + app.uploadBytesToday;

export type AccessPolicy = Pick<SystemOverview, "firewallMode" | "budget">;

const stoppedByLimit = (app: AppEntry, policy: AccessPolicy) =>
  policy.budget.autoBlockOnCap && app.capExceeded && app.rule !== "allow";

/** What the user has chosen for this app, even while protection is paused. */
export function isOnline(app: AppEntry, policy: AccessPolicy): boolean {
  if (app.rule === "block" || stoppedByLimit(app, policy)) return false;
  return app.rule === "allow" || policy.firewallMode === "allowByDefault";
}

/** The rule that flips an app's internet switch, without adding a rule it doesn't need. */
export function flippedRule(app: AppEntry, policy: AccessPolicy): RuleAction {
  if (isOnline(app, policy)) return "block";
  const allowedAnyway = policy.firewallMode === "allowByDefault" && !stoppedByLimit(app, policy);
  return allowedAnyway ? "inherit" : "allow";
}
