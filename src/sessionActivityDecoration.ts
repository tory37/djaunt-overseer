import { BackgroundTask } from "./backgroundWork";
import { backgroundWorkDescription } from "./backgroundWorkText";
import { linkTooltip } from "./connectStatus";
import { sessionIconSpec } from "./sessionIcons";

export const READY_DESCRIPTION = "READY";
export const LINK_BADGE = "↔";
const PART_SEPARATOR = " · ";

export interface SessionActivityInputs {
  isReady: boolean;
  tasks: readonly BackgroundTask[];
  hasBackgroundShell: boolean;
  statusBadge: string | undefined;
  statusText: string | undefined;
  statusColorId: string | undefined;
  linkedPeerNames: readonly string[];
  nowMs: number;
}

export interface SessionActivityDecoration {
  badge: string | undefined;
  tooltip: string | undefined;
  colorId: string | undefined;
}

// The badge slot belongs to the user status, then to a live link; ready and background work show in the color and the tooltip.
export function sessionActivityDecoration(inputs: SessionActivityInputs): SessionActivityDecoration | undefined {
  const linkBadge = inputs.linkedPeerNames.length > 0 ? LINK_BADGE : undefined;
  const badge = inputs.statusBadge || linkBadge;
  const colorId = inputs.isReady ? sessionIconSpec("ready").colorId : inputs.statusColorId;
  const tooltipParts = [
    inputs.isReady ? sessionIconSpec("ready").label : "",
    backgroundWorkDescription(inputs.tasks, inputs.hasBackgroundShell, inputs.nowMs),
    inputs.statusText ?? "",
    linkTooltip(inputs.linkedPeerNames) ?? "",
  ];
  const tooltip = tooltipParts.filter(Boolean).join(PART_SEPARATOR) || undefined;
  if (badge === undefined && colorId === undefined && tooltip === undefined) {
    return undefined;
  }
  return { badge, tooltip, colorId };
}
