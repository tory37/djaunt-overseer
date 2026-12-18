import { LiveSession, LiveStatus } from "./liveParse";

export const AGY_SESSION_KIND = "antigravity";

// A tool call can run silently for minutes, so only ten quiet minutes in an open turn mean it was interrupted.
export const AGY_STALLED_TURN_MS = 10 * 60_000;

const TURN_OPENING_TYPES = new Set(["USER_INPUT", "SYSTEM_MESSAGE", "GENERIC"]);
const PLANNER_RESPONSE_TYPE = "PLANNER_RESPONSE";
const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG_WORKSPACE_PATTERN = /Initializing CLI store manager for workspace (.+?)\s*$/;
const LOG_CONVERSATION_PATTERN = /conversation[ =]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const LOG_PRINT_MODE_PATTERN = /Print mode: conversation=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export interface AgyTranscriptSummary {
  conversationId: string;
  startedAtMs: number | undefined;
  lastEventMs: number | undefined;
  model: string | undefined;
  isTurnOpen: boolean;
}

export interface AgyLivenessEvidence {
  // undefined when this platform can't tell, which is everywhere but Windows.
  isPresenceHeld: boolean | undefined;
  lastGrowthMs: number | undefined;
  nowMs: number;
}

export interface AgyProcessLog {
  cwd: string | undefined;
  conversationIds: Set<string>;
  printModeConversationIds: Set<string>;
}

interface TranscriptLine {
  type?: unknown;
  created_at?: unknown;
  model?: unknown;
  tool_calls?: unknown;
}

export function isAgyConversationId(conversationId: string): boolean {
  return CONVERSATION_ID_PATTERN.test(conversationId);
}

export function emptyAgyTranscriptSummary(conversationId: string): AgyTranscriptSummary {
  return { conversationId, startedAtMs: undefined, lastEventMs: undefined, model: undefined, isTurnOpen: false };
}

// agy updates itself and its format drifts, so a line or type it doesn't know is skipped and never throws.
export function applyTranscriptLines(summary: AgyTranscriptSummary, transcriptText: string): AgyTranscriptSummary {
  const updated = { ...summary };
  for (const lineText of transcriptText.split("\n")) {
    if (lineText.trim() === "") {
      continue;
    }
    let line: TranscriptLine;
    try {
      line = JSON.parse(lineText) as TranscriptLine;
    } catch {
      continue;
    }
    if (typeof line === "object" && line !== null) {
      applyTranscriptLine(updated, line);
    }
  }
  return updated;
}

// The transcript has no turn-end event: a model reply that calls no tool is the last step of a turn.
function applyTranscriptLine(summary: AgyTranscriptSummary, line: TranscriptLine): void {
  const lineMs = typeof line.created_at === "string" ? Date.parse(line.created_at) : NaN;
  if (!Number.isNaN(lineMs)) {
    summary.startedAtMs ??= lineMs;
    summary.lastEventMs = lineMs;
  }
  if (typeof line.type !== "string") {
    return;
  }
  if (TURN_OPENING_TYPES.has(line.type)) {
    summary.isTurnOpen = true;
  } else if (line.type === PLANNER_RESPONSE_TYPE) {
    summary.model = typeof line.model === "string" ? line.model : summary.model;
    summary.isTurnOpen = Array.isArray(line.tool_calls) && line.tool_calls.length > 0;
  }
}

export function agyStatus(summary: AgyTranscriptSummary, evidence: AgyLivenessEvidence): LiveStatus {
  const isStillGrowing = evidence.lastGrowthMs !== undefined && evidence.nowMs - evidence.lastGrowthMs < AGY_STALLED_TURN_MS;
  return summary.isTurnOpen && isStillGrowing ? "busy" : "idle";
}

// The presence lock is held exactly while a process has the conversation open, so a released lock is never a row.
// Where the lock can't be read, only a running turn proves the conversation is open.
export function agyLiveSession(
  summary: AgyTranscriptSummary,
  processLog: { cwd: string | undefined; isPrintMode: boolean },
  evidence: AgyLivenessEvidence,
): LiveSession | undefined {
  if (evidence.isPresenceHeld === false) {
    return undefined;
  }
  const status = agyStatus(summary, evidence);
  if (evidence.isPresenceHeld === undefined && status !== "busy") {
    return undefined;
  }
  return {
    sessionId: summary.conversationId,
    agentId: undefined,
    pid: undefined,
    kind: AGY_SESSION_KIND,
    status,
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name: undefined,
    cwd: processLog.cwd,
    processCount: 1,
    model: summary.model,
    isExecRun: processLog.isPrintMode,
    lastActivityMs: summary.lastEventMs,
    startedAtMs: summary.startedAtMs,
  };
}

export function isAgySession(liveSession: LiveSession | undefined): boolean {
  return liveSession?.kind === AGY_SESSION_KIND;
}

export function emptyAgyProcessLog(): AgyProcessLog {
  return { cwd: undefined, conversationIds: new Set(), printModeConversationIds: new Set() };
}

// The transcript never names its folder, so each process log's workspace line gives the cwd of the conversations it opened.
export function applyProcessLogLines(processLog: AgyProcessLog, logText: string): AgyProcessLog {
  const updated: AgyProcessLog = {
    cwd: processLog.cwd,
    conversationIds: new Set(processLog.conversationIds),
    printModeConversationIds: new Set(processLog.printModeConversationIds),
  };
  for (const lineText of logText.split("\n")) {
    const workspaceMatch = LOG_WORKSPACE_PATTERN.exec(lineText);
    if (workspaceMatch !== null) {
      updated.cwd ??= workspaceMatch[1];
    }
    for (const conversationMatch of lineText.matchAll(LOG_CONVERSATION_PATTERN)) {
      updated.conversationIds.add(conversationMatch[1].toLowerCase());
    }
    const printModeMatch = LOG_PRINT_MODE_PATTERN.exec(lineText);
    if (printModeMatch !== null) {
      updated.printModeConversationIds.add(printModeMatch[1].toLowerCase());
    }
  }
  return updated;
}

// Logs are passed oldest first, so a conversation resumed in another folder takes the newest process's folder.
export function conversationFolders(processLogs: AgyProcessLog[]): Map<string, { cwd: string | undefined; isPrintMode: boolean }> {
  const folders = new Map<string, { cwd: string | undefined; isPrintMode: boolean }>();
  for (const processLog of processLogs) {
    for (const conversationId of processLog.conversationIds) {
      folders.set(conversationId, { cwd: processLog.cwd, isPrintMode: processLog.printModeConversationIds.has(conversationId) });
    }
  }
  return folders;
}
