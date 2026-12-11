import { BackgroundTask } from "./backgroundWork";
import { backgroundWorkDescription } from "./backgroundWorkText";
import { sessionIconSpec } from "./sessionIcons";

export const READY_DESCRIPTION = "READY";
const PART_SEPARATOR = " · ";

export interface SessionActivityInputs {
  isReady: boolean;
  tasks: readonly BackgroundTask[];
  hasBackgroundShell: boolean;
  statusBadge: string | undefined;
  statusText: string | undefined;
  statusColorId: string | undefined;
  nowMs: number;
}

export interface SessionActivityDecoration {
  badge: string | undefined;
  tooltip: string | undefined;
  colorId: string | undefined;
}

// The badge slot belongs to the user status; ready and background work show in the color and the tooltip.
export function sessionActivityDecoration(inputs: SessionActivityInputs): SessionActivityDecoration | undefined {
  const badge = inputs.statusBadge || undefined;
  const colorId = inputs.isReady ? sessionIconSpec("ready").colorId : inputs.statusColorId;
  const tooltipParts = [
    inputs.isReady ? sessionIconSpec("ready").label : "",
    backgroundWorkDescription(inputs.tasks, inputs.hasBackgroundShell, inputs.nowMs),
    inputs.statusText ?? "",
  ];
  const tooltip = tooltipParts.filter(Boolean).join(PART_SEPARATOR) || undefined;
  if (badge === undefined && colorId === undefined && tooltip === undefined) {
    return undefined;
  }
  return { badge, tooltip, colorId };
}
