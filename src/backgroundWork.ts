export type BackgroundWorkKind = "subagent" | "shell" | "monitor" | "wakeup";

export interface BackgroundTask {
  toolUseId: string;
  kind: BackgroundWorkKind;
  description: string;
  startedAtMs: number;
  endsAtMs?: number;
  taskId?: string;
}

export interface BackgroundWorkState {
  openTasks: Record<string, BackgroundTask>;
}

export const STALE_TASK_MS = 2 * 60 * 60 * 1000;

const MAX_DESCRIPTION_LENGTH = 120;
const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task"]);
const FINAL_TASK_STATUSES = new Set(["completed", "failed", "killed", "stopped", "cancelled", "error", "timeout"]);
const TASK_STOP_ID_FIELDS = ["task_id", "taskId", "id"];
const ASYNC_AGENT_ACK_PREFIX = "Async agent launched";
const TASK_NOTIFICATION_MARKER = "<task-notification>";
const TOOL_USE_ID_TAG_PATTERN = /<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/;
const TASK_ID_TAG_PATTERN = /<task-id>\s*([^<\s]+)\s*<\/task-id>/;
const STATUS_TAG_PATTERN = /<status>\s*([^<\s]+)\s*<\/status>/;
// Launch acks name the id TaskStop takes: "agentId: a…", "with ID: b…", "(task b…".
const LAUNCH_ACK_TASK_ID_PATTERN = /(?:agentId: |with ID: |\(task )([A-Za-z0-9_-]+)/;
const MONITOR_LIFETIME_PATTERN = /expires in (\d+)([smh])\b/;
const MONITOR_EXPIRED_EVENT_MARKER = "<event>[Monitor expired";
const UNIT_MS: Record<string, number> = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000 };
// Claude Code writes these as user records, but the user did not type them.
const NON_PROMPT_PREFIXES = [
  "<local-command-stdout>",
  "<local-command-stderr>",
  TASK_NOTIFICATION_MARKER,
  "<bash-input>",
  "<bash-stdout>",
  "<bash-stderr>",
  "[Request interrupted",
];

type TranscriptRecord = Record<string, unknown>;

export function createBackgroundWorkState(): BackgroundWorkState {
  return { openTasks: {} };
}

// Takes raw lines or parsed records appended since the last fold; folding in chunks gives the same state as all at once.
export function foldBackgroundWork(state: BackgroundWorkState, lines: readonly unknown[]): BackgroundWorkState {
  const openTasks = { ...state.openTasks };
  for (const line of lines) {
    const record = toRecord(line);
    if (record !== undefined) {
      foldRecord(openTasks, record);
    }
  }
  return { openTasks };
}

export function inFlightTasks(state: BackgroundWorkState, nowMs: number): BackgroundTask[] {
  return Object.values(state.openTasks)
    .filter((task) => {
      const isPastEnd = task.endsAtMs !== undefined && task.endsAtMs <= nowMs;
      const isStale = nowMs - task.startedAtMs > STALE_TASK_MS;
      return !isPastEnd && !isStale;
    })
    .sort((left, right) => left.startedAtMs - right.startedAtMs);
}

function foldRecord(openTasks: Record<string, BackgroundTask>, record: TranscriptRecord): void {
  if (record.type === "queue-operation") {
    if (typeof record.content === "string") {
      closeFromNotification(openTasks, record.content);
    }
    return;
  }
  const messageContent = asRecord(record.message)?.content;
  if (record.type === "assistant") {
    const timestampMs = parseTimestampMs(record.timestamp);
    for (const block of contentBlocks(messageContent)) {
      if (block.type === "tool_use") {
        foldToolUse(openTasks, block, timestampMs);
      }
    }
    return;
  }
  if (record.type !== "user") {
    return;
  }
  const userText = userTextOf(messageContent);
  if (userText?.includes(TASK_NOTIFICATION_MARKER)) {
    closeFromNotification(openTasks, userText);
    return;
  }
  const toolResults = contentBlocks(messageContent).filter((block) => block.type === "tool_result");
  for (const toolResult of toolResults) {
    foldToolResult(openTasks, toolResult);
  }
  const isInjectedRecord = record.isMeta === true || record.isCompactSummary === true;
  if (toolResults.length === 0 && !isInjectedRecord && isTypedPrompt(userText)) {
    closeTasksOfKind(openTasks, "wakeup");
  }
}

function foldToolUse(openTasks: Record<string, BackgroundTask>, toolUse: TranscriptRecord, timestampMs: number | undefined): void {
  const toolUseId = toolUse.id;
  const toolName = toolUse.name;
  const input = asRecord(toolUse.input) ?? {};
  if (typeof toolUseId !== "string" || typeof toolName !== "string") {
    return;
  }
  if (toolName === "TaskStop") {
    closeStoppedTask(openTasks, input);
    return;
  }
  if (toolName === "ScheduleWakeup") {
    closeTasksOfKind(openTasks, "wakeup");
    const delaySeconds = input.delaySeconds;
    if (input.stop === true || typeof delaySeconds !== "number" || timestampMs === undefined) {
      return;
    }
    openTasks[toolUseId] = {
      toolUseId,
      kind: "wakeup",
      description: descriptionOf(input.reason),
      startedAtMs: timestampMs,
      endsAtMs: timestampMs + delaySeconds * 1000,
    };
    return;
  }
  const kind = backgroundKindOf(toolName, input);
  if (kind === undefined || timestampMs === undefined) {
    return;
  }
  const description = descriptionOf(input.description) || descriptionOf(input.command);
  openTasks[toolUseId] = { toolUseId, kind, description, startedAtMs: timestampMs };
}

function backgroundKindOf(toolName: string, input: TranscriptRecord): BackgroundWorkKind | undefined {
  if (SUBAGENT_TOOL_NAMES.has(toolName)) {
    return "subagent";
  }
  if (toolName === "Bash" && input.run_in_background === true) {
    return "shell";
  }
  if (toolName === "Monitor") {
    return "monitor";
  }
  return undefined;
}

function foldToolResult(openTasks: Record<string, BackgroundTask>, toolResult: TranscriptRecord): void {
  const toolUseId = toolResult.tool_use_id;
  if (typeof toolUseId !== "string") {
    return;
  }
  const task = openTasks[toolUseId];
  if (task === undefined) {
    return;
  }
  if (toolResult.is_error === true) {
    delete openTasks[toolUseId];
    return;
  }
  const resultText = userTextOf(toolResult.content) ?? "";
  const isForegroundSubagent = task.kind === "subagent" && !resultText.trimStart().startsWith(ASYNC_AGENT_ACK_PREFIX);
  if (isForegroundSubagent) {
    delete openTasks[toolUseId];
    return;
  }
  const taskId = LAUNCH_ACK_TASK_ID_PATTERN.exec(resultText)?.[1];
  const endsAtMs = task.kind === "monitor" ? monitorEndsAtMs(task.startedAtMs, resultText) : undefined;
  openTasks[toolUseId] = { ...task, ...(taskId !== undefined && { taskId }), ...(endsAtMs !== undefined && { endsAtMs }) };
}

function monitorEndsAtMs(startedAtMs: number, ackText: string): number | undefined {
  const lifetime = MONITOR_LIFETIME_PATTERN.exec(ackText);
  return lifetime === null ? undefined : startedAtMs + Number(lifetime[1]) * UNIT_MS[lifetime[2]];
}

function closeFromNotification(openTasks: Record<string, BackgroundTask>, notificationText: string): void {
  const status = STATUS_TAG_PATTERN.exec(notificationText)?.[1]?.toLowerCase();
  // A Monitor's notices carry no status; its last one is an expiry event.
  const isFinal = (status !== undefined && FINAL_TASK_STATUSES.has(status)) || notificationText.includes(MONITOR_EXPIRED_EVENT_MARKER);
  if (!isFinal) {
    return;
  }
  const toolUseId = TOOL_USE_ID_TAG_PATTERN.exec(notificationText)?.[1];
  const taskId = TASK_ID_TAG_PATTERN.exec(notificationText)?.[1];
  if (toolUseId !== undefined && openTasks[toolUseId] !== undefined) {
    delete openTasks[toolUseId];
    return;
  }
  if (taskId !== undefined) {
    closeTaskMatching(openTasks, taskId);
  }
}

function closeStoppedTask(openTasks: Record<string, BackgroundTask>, input: TranscriptRecord): void {
  for (const fieldName of TASK_STOP_ID_FIELDS) {
    const stoppedId = input[fieldName];
    if (typeof stoppedId === "string") {
      closeTaskMatching(openTasks, stoppedId);
    }
  }
}

function closeTaskMatching(openTasks: Record<string, BackgroundTask>, id: string): void {
  for (const task of Object.values(openTasks)) {
    if (task.toolUseId === id || task.taskId === id) {
      delete openTasks[task.toolUseId];
    }
  }
}

function closeTasksOfKind(openTasks: Record<string, BackgroundTask>, kind: BackgroundWorkKind): void {
  for (const task of Object.values(openTasks)) {
    if (task.kind === kind) {
      delete openTasks[task.toolUseId];
    }
  }
}

function isTypedPrompt(userText: string | undefined): boolean {
  const trimmedText = userText?.trim() ?? "";
  return trimmedText !== "" && !NON_PROMPT_PREFIXES.some((prefix) => trimmedText.startsWith(prefix));
}

// Message and tool result content is a plain string or a list of blocks; only text blocks count.
function userTextOf(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }
  const texts = contentBlocks(content)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string);
  return texts.length === 0 ? undefined : texts.join("\n");
}

function contentBlocks(content: unknown): TranscriptRecord[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return content.map(asRecord).filter((block): block is TranscriptRecord => block !== undefined);
}

function descriptionOf(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_DESCRIPTION_LENGTH ? `${oneLine.slice(0, MAX_DESCRIPTION_LENGTH - 1)}…` : oneLine;
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const timestampMs = Date.parse(value);
  return Number.isNaN(timestampMs) ? undefined : timestampMs;
}

function toRecord(line: unknown): TranscriptRecord | undefined {
  if (typeof line !== "string") {
    return asRecord(line);
  }
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): TranscriptRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as TranscriptRecord) : undefined;
}
