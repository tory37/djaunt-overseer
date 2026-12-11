import { BackgroundTask } from "./backgroundWork";
import { backgroundWorkDescription, isWatching } from "./backgroundWorkText";
import { sessionIconSpec } from "./sessionIcons";

export const READY_DESCRIPTION = "READY";
const READY_BADGE = "●";
const WATCHING_BADGE = "W";
const WAKEUP_BADGE = "Z";
const MAX_AGENT_BADGE_COUNT = 9;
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

// Ready and background work take the badge slot from the user status, since they need a look now.
export function sessionActivityDecoration(inputs: SessionActivityInputs): SessionActivityDecoration | undefined {
  const readyBadge = inputs.isReady ? READY_BADGE : "";
  const activityBadge = readyBadge + backgroundWorkBadge(inputs.tasks, inputs.hasBackgroundShell);
  const badge = activityBadge === "" ? inputs.statusBadge || undefined : activityBadge;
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

function backgroundWorkBadge(tasks: readonly BackgroundTask[], hasBackgroundShell: boolean): string {
  const agentCount = tasks.filter((task) => task.kind === "subagent").length;
  if (agentCount > 0) {
    return String(Math.min(agentCount, MAX_AGENT_BADGE_COUNT));
  }
  if (isWatching(tasks, hasBackgroundShell)) {
    return WATCHING_BADGE;
  }
  return tasks.some((task) => task.kind === "wakeup") ? WAKEUP_BADGE : "";
}
