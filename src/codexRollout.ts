import { LiveSession, LiveStatus } from "./liveParse";

export const CODEX_SESSION_KIND = "codex";

const EXEC_ORIGINATOR = "codex_exec";

// A tool call can run silently for minutes, so only ten quiet minutes in an open turn mean its process is gone or was interrupted.
export const CODEX_STALLED_TURN_MS = 10 * 60_000;

// The pid file and the process table round the start time differently, so they may disagree slightly.
const DAEMON_START_TOLERANCE_MS = 5_000;

const TURN_END_EVENT_PATTERN = /abort|interrupt/;

// Codex has no per-session process to ask, so an idle interactive session stays a row only while it was recently used.
export const CODEX_RECENT_MS = 2 * 60 * 60_000;

const WINDOWS_TO_UNIX_EPOCH_MS = 11_644_473_600_000;
const FILETIME_TICKS_PER_MS = 10_000;

export interface CodexRolloutSummary {
  sessionId: string | undefined;
  cwd: string | undefined;
  originator: string | undefined;
  model: string | undefined;
  parentThreadId: string | undefined;
  isTurnOpen: boolean;
  lastEventMs: number | undefined;
}

export interface CodexDaemon {
  pid: number;
  startedAtMs: number | undefined;
}

export interface CodexLivenessEvidence {
  isDaemonAlive: boolean;
  daemonStartedAtMs: number | undefined;
  lastGrowthMs: number | undefined;
  nowMs: number;
}

interface RolloutLine {
  timestamp?: unknown;
  type?: unknown;
  payload?: {
    type?: unknown;
    id?: unknown;
    cwd?: unknown;
    originator?: unknown;
    model?: unknown;
    parent_thread_id?: unknown;
    source?: { subagent?: { thread_spawn?: { parent_thread_id?: unknown } } };
  };
}

export function emptyRolloutSummary(): CodexRolloutSummary {
  return {
    sessionId: undefined,
    cwd: undefined,
    originator: undefined,
    model: undefined,
    parentThreadId: undefined,
    isTurnOpen: false,
    lastEventMs: undefined,
  };
}

// The rollout format is undocumented, so a line that doesn't parse is skipped and never throws.
export function applyRolloutLines(summary: CodexRolloutSummary, rolloutText: string): CodexRolloutSummary {
  const updated = { ...summary };
  for (const lineText of rolloutText.split("\n")) {
    if (lineText.trim() === "") {
      continue;
    }
    let line: RolloutLine;
    try {
      line = JSON.parse(lineText) as RolloutLine;
    } catch {
      continue;
    }
    if (typeof line !== "object" || line === null) {
      continue;
    }
    applyRolloutLine(updated, line);
  }
  return updated;
}

function applyRolloutLine(summary: CodexRolloutSummary, line: RolloutLine): void {
  const lineMs = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
  if (!Number.isNaN(lineMs)) {
    summary.lastEventMs = lineMs;
  }
  const payload = typeof line.payload === "object" && line.payload !== null ? line.payload : {};
  if (line.type === "session_meta") {
    summary.sessionId = typeof payload.id === "string" ? payload.id : summary.sessionId;
    summary.cwd = typeof payload.cwd === "string" ? payload.cwd : summary.cwd;
    summary.originator = typeof payload.originator === "string" ? payload.originator : summary.originator;
    const parent = payload.parent_thread_id ?? payload.source?.subagent?.thread_spawn?.parent_thread_id;
    if (typeof parent === "string" && parent.length > 0) {
      summary.parentThreadId = parent;
    }
  } else if (line.type === "turn_context" && typeof payload.model === "string") {
    summary.model = payload.model;
  } else if (line.type === "event_msg" && payload.type === "task_started") {
    summary.isTurnOpen = true;
  } else if (line.type === "event_msg" && payload.type === "task_complete") {
    summary.isTurnOpen = false;
  } else if (line.type === "event_msg" && typeof payload.type === "string" && TURN_END_EVENT_PATTERN.test(payload.type)) {
    summary.isTurnOpen = false;
  }
}

// A killed process leaves its turn open forever, so an open turn counts as busy only with a live process behind it.
export function codexStatus(summary: CodexRolloutSummary, evidence: CodexLivenessEvidence): LiveStatus {
  if (!summary.isTurnOpen) {
    return "idle";
  }
  const isStillGrowing = evidence.lastGrowthMs !== undefined && evidence.nowMs - evidence.lastGrowthMs < CODEX_STALLED_TURN_MS;
  if (summary.originator === EXEC_ORIGINATOR) {
    return isStillGrowing ? "busy" : "idle";
  }
  // An interrupt may write no event we know, so a long-silent open turn reads idle even with the daemon up.
  const hasStalled = evidence.lastGrowthMs !== undefined && !isStillGrowing;
  if (hasStalled) {
    return "idle";
  }
  // A daemon started after the turn's last write is a restart, so it is not running that turn.
  const daemonPredatesLastWrite =
    evidence.daemonStartedAtMs === undefined ||
    summary.lastEventMs === undefined ||
    evidence.daemonStartedAtMs <= summary.lastEventMs;
  return evidence.isDaemonAlive && daemonPredatesLastWrite ? "busy" : "idle";
}

// Exec runs are headless with nothing to open, and a subagent belongs to its parent's session, so both are rows only while busy.
export function codexLiveSession(summary: CodexRolloutSummary, evidence: CodexLivenessEvidence): LiveSession | undefined {
  if (summary.sessionId === undefined) {
    return undefined;
  }
  const status = codexStatus(summary, evidence);
  const isExec = summary.originator === EXEC_ORIGINATOR;
  const isSubagent = summary.parentThreadId !== undefined;
  const wasRecentlyUsed = summary.lastEventMs !== undefined && evidence.nowMs - summary.lastEventMs < CODEX_RECENT_MS;
  const isRow = status === "busy" || (!isExec && !isSubagent && wasRecentlyUsed);
  if (!isRow) {
    return undefined;
  }
  return {
    sessionId: summary.sessionId,
    agentId: undefined,
    pid: undefined,
    kind: CODEX_SESSION_KIND,
    status,
    isWaitingWithBackgroundShell: false,
    hasBackgroundShell: false,
    name: undefined,
    cwd: summary.cwd,
    processCount: 1,
    model: summary.model,
    parentSessionId: summary.parentThreadId,
    isExecRun: isExec,
    lastActivityMs: summary.lastEventMs,
  };
}

export function isCodexSession(liveSession: LiveSession | undefined): boolean {
  return liveSession?.kind === CODEX_SESSION_KIND;
}

export function parseDaemonPidFile(pidFileText: string, platform: NodeJS.Platform = process.platform): CodexDaemon | undefined {
  let pidFile: unknown;
  try {
    pidFile = JSON.parse(pidFileText);
  } catch {
    return undefined;
  }
  if (typeof pidFile !== "object" || pidFile === null) {
    return undefined;
  }
  const { pid, processStartTime } = pidFile as { pid?: unknown; processStartTime?: unknown };
  if (typeof pid !== "number") {
    return undefined;
  }
  return { pid, startedAtMs: platform === "win32" ? windowsFiletimeToMs(processStartTime) : undefined };
}

// The OS reuses pids, so a live pid is the daemon only when it was created when the pid file says.
export function isSameDaemonProcess(daemonStartedAtMs: number, processCreatedAtMs: number | undefined): boolean {
  return processCreatedAtMs !== undefined && Math.abs(processCreatedAtMs - daemonStartedAtMs) <= DAEMON_START_TOLERANCE_MS;
}

// On Windows the daemon writes its start time as a FILETIME: 100 ns ticks since 1601.
function windowsFiletimeToMs(filetime: unknown): number | undefined {
  if (typeof filetime !== "string" || !/^\d+$/.test(filetime)) {
    return undefined;
  }
  return Number(filetime) / FILETIME_TICKS_PER_MS - WINDOWS_TO_UNIX_EPOCH_MS;
}

// Rollouts live under sessions/YYYY/MM/DD by the local date the session started.
export function rolloutDayDirs(nowMs: number, dayCount: number): string[] {
  const dayDirs: string[] = [];
  for (let daysBack = 0; daysBack < dayCount; daysBack++) {
    const day = new Date(nowMs);
    day.setDate(day.getDate() - daysBack);
    const month = String(day.getMonth() + 1).padStart(2, "0");
    const dayOfMonth = String(day.getDate()).padStart(2, "0");
    dayDirs.push(`${day.getFullYear()}/${month}/${dayOfMonth}`);
  }
  return dayDirs;
}

export function isRolloutFileName(fileName: string): boolean {
  return fileName.startsWith("rollout-") && fileName.endsWith(".jsonl");
}
