// TypeScript mirrors of the Rust structs in `crates/gauge-core/src/model.rs`.
// Notice how Rust's `#[serde(rename_all = "camelCase")]` keeps field names
// consistent across Rust and TypeScript.

export type FirewallMode = "allowByDefault" | "blockByDefault";

export type RuleAction = "inherit" | "allow" | "block";

export type EngineStage = "preview" | "activeWfp";

export type ActivityKind = "ruleChange" | "modeChange" | "budgetChange" | "system";

export interface AppEntry {
  id: string;
  name: string;
  exeName: string;
  exePath: string;
  processCount: number;
  isRunning: boolean;
  rule: RuleAction;
  effectiveAllowed: boolean;
  downloadBytesToday: number;
  uploadBytesToday: number;
  rateDownBps: number;
  rateUpBps: number;
  dailyCapMb: number | null;
}

export interface DataBudgetConfig {
  monthlyCapGb: number;
  dailyCapGb: number;
  warnAtPercent: number;
  autoBlockOnCap: boolean;
}

export interface SystemOverview {
  firewallEnabled: boolean;
  firewallMode: FirewallMode;
  engineStage: EngineStage;
  totalApps: number;
  runningApps: number;
  blockedApps: number;
  allowedApps: number;
  customRulesCount: number;
  totalBytesToday: number;
  budget: DataBudgetConfig;
}

export interface ActivityEntry {
  id: number;
  timestampMs: number;
  subject: string;
  detail: string;
  kind: ActivityKind;
}
