import type { LiveStatus } from "./liveParse";

// The focused session speaks for the window. With none focused, any busy session counts.
export function isAgentWorking(turnStatuses: ReadonlyMap<string, LiveStatus>, focusedSessionId: string | undefined): boolean {
  if (focusedSessionId !== undefined) {
    return turnStatuses.get(focusedSessionId) === "busy";
  }
  return [...turnStatuses.values()].includes("busy");
}
