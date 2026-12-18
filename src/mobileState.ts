import { HostStatus } from "../host/src/protocol";

export const ENABLED_SETTING = "overseer.mobile.enabled";
export const MOBILE_UNSUPPORTED_REASON = "Overseer Mobile isn't supported on macOS or Linux yet. It runs on Windows only.";
const HOST_STOPPED_REASON = "The host is not running. Run Overseer: Turn On Overseer Mobile to start it.";

export type MobileState =
  | { kind: "off"; sessionCount: number }
  | { kind: "busy"; isTurningOn: boolean }
  | { kind: "running"; sessionCount: number }
  | { kind: "failed"; reason: string };

export interface MobileFacts {
  isEnabled: boolean;
  isWorking: boolean;
  failure: string | undefined;
  hostStatus: HostStatus | undefined;
}

export function mobileStateOf({ isEnabled, isWorking, failure, hostStatus }: MobileFacts): MobileState {
  if (isWorking) {
    return { kind: "busy", isTurningOn: isEnabled };
  }
  if (isEnabled && hostStatus !== undefined && !hostStatus.isDraining) {
    return { kind: "running", sessionCount: hostStatus.sessionCount };
  }
  if (failure !== undefined) {
    return { kind: "failed", reason: failure };
  }
  return isEnabled ? { kind: "failed", reason: HOST_STOPPED_REASON } : { kind: "off", sessionCount: hostStatus?.sessionCount ?? 0 };
}

export function sessionCountText(sessionCount: number): string {
  return sessionCount === 1 ? "1 session" : `${sessionCount} sessions`;
}

export function mobileStateText(state: MobileState): string {
  switch (state.kind) {
    case "off":
      return state.sessionCount === 0 ? "Off" : `Off. ${sessionCountText(state.sessionCount)} still running. The host stops after the last one ends.`;
    case "busy":
      return state.isTurningOn ? "Installing and starting the host…" : "Turning off…";
    case "running":
      return `Running, ${sessionCountText(state.sessionCount)}`;
    case "failed":
      return `Failed. ${state.reason}`;
  }
}
