export type UsageAi = "claude" | "codex" | "agy";
export const USAGE_AIS: readonly UsageAi[] = ["claude", "codex", "agy"];

export type UsageWindowKind = "short" | "weekly" | "other";

export interface MeasuredWindow {
  kind: UsageWindowKind;
  windowMinutes: number;
  // The models that share this limit, for an AI that has more than one set of limits.
  group: string | null;
  usedPercent: number;
  resetsAtMs: number | null;
  measuredAtMs: number;
}

export interface UsageWindow extends Omit<MeasuredWindow, "usedPercent"> {
  // Null: the window has reset since it was measured, so nobody knows the number now.
  usedPercent: number | null;
}

export type UsageGap = "noData" | "notInstalled" | "tooOld" | "failed";

export interface AiUsage {
  ai: UsageAi;
  windows: UsageWindow[];
  // Set only when there are no windows to show.
  unavailable: UsageGap | null;
}

export interface UsageReport {
  // This computer's clock, so a phone can tell how far its own clock is off.
  readAtMs: number;
  ais: AiUsage[];
}

export const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const SHORT_WINDOW_MINUTES = 5 * 60;
export const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60;
const LONGEST_SHORT_WINDOW_MINUTES = 24 * 60;
// Codex has reported a minute less than the whole window.
const WEEKLY_TOLERANCE_MINUTES = 60;
export const MAX_USAGE_AGE_MS = 8 * DAY_MS;
const CLOCK_TOLERANCE_MS = 5 * MINUTE_MS;

export function windowKindOf(windowMinutes: number): UsageWindowKind {
  if (windowMinutes <= LONGEST_SHORT_WINDOW_MINUTES) {
    return "short";
  }
  return Math.abs(windowMinutes - WEEKLY_WINDOW_MINUTES) <= WEEKLY_TOLERANCE_MINUTES ? "weekly" : "other";
}

// Undefined for anything that isn't a percentage, so a missing number never turns into 0%.
export function percentOf(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.min(100, Math.round(value * 100) / 100);
}

export function epochSecondsToMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;
}

// A time well in the future comes from a clock that was wrong, so its age is unknown.
export function isPlausibleTime(measuredAtMs: number, nowMs: number): boolean {
  return measuredAtMs <= nowMs + CLOCK_TOLERANCE_MS;
}

function resetMsOf({ resetsAtMs, measuredAtMs, windowMinutes }: MeasuredWindow): number {
  return resetsAtMs ?? measuredAtMs + windowMinutes * MINUTE_MS;
}

export function windowsAt(measuredWindows: MeasuredWindow[], nowMs: number): UsageWindow[] {
  return measuredWindows
    .filter(({ measuredAtMs }) => isPlausibleTime(measuredAtMs, nowMs) && nowMs - measuredAtMs < MAX_USAGE_AGE_MS)
    .map((window) => ({
      ...window,
      measuredAtMs: Math.min(window.measuredAtMs, nowMs),
      usedPercent: resetMsOf(window) <= nowMs ? null : window.usedPercent,
    }));
}

export function aiUsageAt(ai: UsageAi, measuredWindows: MeasuredWindow[], gap: UsageGap, nowMs: number): AiUsage {
  const windows = windowsAt(measuredWindows, nowMs);
  return { ai, windows, unavailable: windows.length === 0 ? gap : null };
}

export function jsonObjectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    return jsonObjectOf(JSON.parse(text));
  } catch {
    return undefined;
  }
}
