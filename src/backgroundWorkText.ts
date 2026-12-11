import { BackgroundTask, BackgroundWorkKind } from "./backgroundWork";

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const PART_SEPARATOR = " · ";

const TOOLTIP_ICONS: Record<BackgroundWorkKind, string> = {
  subagent: "$(hubot)",
  monitor: "$(eye)",
  shell: "$(terminal)",
  wakeup: "$(clock)",
};

const UNNAMED_TASK_TEXT: Record<BackgroundWorkKind, string> = {
  subagent: "Agent",
  monitor: "Monitor",
  shell: "Background shell",
  wakeup: "Wakeup",
};

const BACKGROUND_SHELL_ONLY_LINE = "$(eye) Waiting on a background shell";

// The row description's lead: agents, then watching, then the next wakeup. Empty when nothing runs in the background.
export function backgroundWorkDescription(tasks: readonly BackgroundTask[], hasBackgroundShell: boolean, nowMs: number): string {
  const parts: string[] = [];
  const agentCount = tasks.filter((task) => task.kind === "subagent").length;
  if (agentCount > 0) {
    parts.push(agentCount === 1 ? "1 agent" : `${agentCount} agents`);
  }
  if (isWatching(tasks, hasBackgroundShell)) {
    parts.push("watching");
  }
  const nextWakeupMs = nextWakeupAtMs(tasks);
  if (nextWakeupMs !== undefined) {
    parts.push(`wakes in ${durationText(nextWakeupMs - nowMs)}`);
  }
  return parts.join(PART_SEPARATOR);
}

// One markdown line per task, with codicons, for the row's hover.
export function backgroundWorkTooltipLines(tasks: readonly BackgroundTask[], hasBackgroundShell: boolean, nowMs: number): string[] {
  const lines = tasks.map((task) => taskLine(task, nowMs));
  const hasWatchTask = tasks.some((task) => task.kind === "monitor" || task.kind === "shell");
  if (hasBackgroundShell && !hasWatchTask) {
    lines.push(BACKGROUND_SHELL_ONLY_LINE);
  }
  return lines;
}

function taskLine(task: BackgroundTask, nowMs: number): string {
  const name = escapeMarkdown(task.description || UNNAMED_TASK_TEXT[task.kind]);
  const timeText = task.kind === "wakeup" && task.endsAtMs !== undefined
    ? `wakes in ${durationText(task.endsAtMs - nowMs)}`
    : durationText(nowMs - task.startedAtMs);
  return `${TOOLTIP_ICONS[task.kind]} ${name}${PART_SEPARATOR}${timeText}`;
}

// Agents or watching; a pending wakeup alone is not running.
export function isRunningInBackground(tasks: readonly BackgroundTask[], hasBackgroundShell: boolean): boolean {
  return tasks.some((task) => task.kind === "subagent") || isWatching(tasks, hasBackgroundShell);
}

function isWatching(tasks: readonly BackgroundTask[], hasBackgroundShell: boolean): boolean {
  return hasBackgroundShell || tasks.some((task) => task.kind === "monitor" || task.kind === "shell");
}

function nextWakeupAtMs(tasks: readonly BackgroundTask[]): number | undefined {
  const wakeupTimesMs = tasks
    .filter((task) => task.kind === "wakeup" && task.endsAtMs !== undefined)
    .map((task) => task.endsAtMs as number);
  return wakeupTimesMs.length === 0 ? undefined : Math.min(...wakeupTimesMs);
}

function durationText(durationMs: number): string {
  const totalMinutes = Math.floor(durationMs / MS_PER_MINUTE);
  if (totalMinutes < 1) {
    return "<1m";
  }
  if (totalMinutes < MINUTES_PER_HOUR) {
    return `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>$]/g, "\\$&");
}
