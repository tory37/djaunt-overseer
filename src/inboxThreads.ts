import * as fs from "fs";
import * as path from "path";

export const THREAD_STATES = ["WORKING", "INPUT_REQUIRED", "DONE", "BLOCKED", "DECLINED", "STOPPED"] as const;
export type ThreadState = (typeof THREAD_STATES)[number];
export type AgentKind = "claude" | "codex" | "antigravity";
// Older threads name Antigravity by its model family.
const AGENT_KINDS_BY_PEER_KIND: Record<string, AgentKind> = {
  claude: "claude",
  codex: "codex",
  antigravity: "antigravity",
  gemini: "antigravity",
};
const CLOSED_THREAD_STATES: ReadonlySet<ThreadState> = new Set(["DONE", "DECLINED", "STOPPED"]);
// /djt-connect writes "stop" to the state file when the user stops a thread.
const STATE_ALIASES: Record<string, ThreadState> = { STOP: "STOPPED" };
const LOG_FILE_NAME = "log.md";
const STATE_FILE_NAME = "state";
const SUMMARY_HEADING = "## Summary";
const MS_PER_DAY = 24 * 60 * 60_000;

const MESSAGE_STATE_WORDS = [...THREAD_STATES, ...Object.keys(STATE_ALIASES)].join("|");
const MESSAGE_STATE_PATTERN = new RegExp(`(?:^|\\s)(${MESSAGE_STATE_WORDS})(?=:|\\s|$)`);
const DIRECTION_PATTERN = /->|→|<-|←/;
const REPLY_ARROWS = new Set(["<-", "←"]);
const LIST_MARKER_PATTERN = /^[-*]\s+/;
const LINE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\s+/;
const LINE_TIME_PATTERN = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s+|$)/;
const LEADING_NUMBER_PATTERN = /^(\d+)\s+/;
const MESSAGE_NUMBER_PATTERN = /(?:^|\s)msg=(\d+)(?=\s|$)/;
const REQUESTER_PATTERN = /(?:^|\s)requester=(.+?)(?=\s+\w+=|$)/;
const PEER_PATTERN = /(?:^|\s)peer=(.+?)(?=\s+\w+=|$)/;
const PEER_KIND_PATTERN = /(?:^|\s)peer_kind=(\S+)/;
const PEER_MODEL_PATTERN = /(?:^|\s)peer_model=(\S+)/;
const PEER_DISPLAY_NAME_PATTERN = /(?:^|\s)peer_name=(.+?)(?=\s+\w+=|$)/;
const SUMMARY_LINE_PATTERN = /^Summary:\s*(.*)$/;
const UNKNOWN_PARTICIPANT = "unknown";
const THREAD_DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})/;

export interface ThreadMessage {
  atLabel: string;
  atMs: number | undefined;
  n: number;
  from: string;
  to: string;
  state: ThreadState;
  progress: string;
}

interface ThreadLog {
  messages: ThreadMessage[];
  summary?: string;
  peerName?: string;
  peerDisplayName?: string;
  peerKind?: AgentKind;
  peerModel?: string;
}

export interface InboxThread extends ThreadLog {
  id: string;
  dir: string;
  state: ThreadState;
  lastActivityMs: number;
}

interface LoggedMessage {
  lineDayStartMs: number | undefined;
  timeOfDayMs: number | undefined;
  atLabel: string;
  n: number | undefined;
  sender: string;
  receiver: string;
  isReply: boolean;
  state: ThreadState;
  progress: string;
}

export function isOpenThreadState(state: ThreadState): boolean {
  return !CLOSED_THREAD_STATES.has(state);
}

export function parseThreadState(stateText: string): ThreadState | undefined {
  const word = stateText.trim().toUpperCase();
  const aliasedState = STATE_ALIASES[word];
  if (aliasedState !== undefined) {
    return aliasedState;
  }
  return (THREAD_STATES as readonly string[]).includes(word) ? (word as ThreadState) : undefined;
}

// Agents drift from the /djt-connect format, so a line counts when it has an arrow and a state word after it.
// Time, a leading number or msg=<n>, and the sender are optional; a missing sender is the thread's requester.
// "A ← B" and "← B" are B's replies.
export function parseThreadLog(threadId: string, logText: string): ThreadLog {
  const loggedMessages: LoggedMessage[] = [];
  const lines = logText.split("\n");
  const firstLine = lines.find((line) => line.trim() !== "")?.trim() ?? "";
  const header = firstLine.startsWith("# ") ? firstLine : "";
  const peerKind = PEER_KIND_PATTERN.exec(header)?.[1]?.toLowerCase();
  let headerRequester: string | undefined;
  let firstSender: string | undefined;
  for (const rawLine of lines) {
    const line = rawLine.trim().replace(LIST_MARKER_PATTERN, "");
    headerRequester ??= REQUESTER_PATTERN.exec(line)?.[1]?.trim();
    firstSender ??= firstArrowLineSender(line);
    const loggedMessage = parseMessageLine(line);
    if (loggedMessage !== undefined) {
      loggedMessages.push(loggedMessage);
    }
  }
  const requester = headerRequester ?? firstSender ?? UNKNOWN_PARTICIPANT;
  return {
    messages: timedMessages(threadId, loggedMessages, requester),
    summary: summarySection(logText),
    peerName: PEER_PATTERN.exec(header)?.[1],
    peerDisplayName: PEER_DISPLAY_NAME_PATTERN.exec(header)?.[1]?.trim() || undefined,
    peerKind: agentKindOf(peerKind),
    peerModel: PEER_MODEL_PATTERN.exec(header)?.[1],
  };
}

function agentKindOf(peerKind: string | undefined): AgentKind | undefined {
  return peerKind !== undefined && Object.hasOwn(AGENT_KINDS_BY_PEER_KIND, peerKind) ? AGENT_KINDS_BY_PEER_KIND[peerKind] : undefined;
}

function parseMessageLine(line: string): LoggedMessage | undefined {
  const directionMatch = DIRECTION_PATTERN.exec(line);
  if (directionMatch === null) {
    return undefined;
  }
  const afterArrow = line.slice(directionMatch.index + directionMatch[0].length);
  const stateMatch = MESSAGE_STATE_PATTERN.exec(afterArrow);
  const state = stateMatch === null ? undefined : parseThreadState(stateMatch[1]);
  if (stateMatch === null || state === undefined) {
    return undefined;
  }
  const { dateMatch, timeMatch, leadingNumberMatch, senderText } = splitLinePrefix(line.slice(0, directionMatch.index));
  const receiverText = afterArrow.slice(0, stateMatch.index);
  const messageNumberMatch = MESSAGE_NUMBER_PATTERN.exec(senderText) ?? MESSAGE_NUMBER_PATTERN.exec(receiverText);
  const afterState = afterArrow.slice(stateMatch.index + stateMatch[0].length);
  const progressColonIndex = afterState.indexOf(":");
  const [, hours, minutes, seconds] = timeMatch ?? [];
  return {
    lineDayStartMs: dateMatch === null ? undefined : localDayStart(dateMatch[1], dateMatch[2], dateMatch[3]),
    timeOfDayMs: timeMatch === null ? undefined : ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds ?? 0)) * 1000,
    atLabel: timeMatch === null ? "" : [hours, minutes, seconds].filter((part) => part !== undefined).join(":"),
    n: Number(messageNumberMatch?.[1] ?? leadingNumberMatch?.[1] ?? Number.NaN) || undefined,
    sender: withoutMessageNumber(senderText),
    receiver: withoutMessageNumber(receiverText),
    isReply: REPLY_ARROWS.has(directionMatch[0]),
    state,
    progress: (progressColonIndex === -1 ? afterState : afterState.slice(progressColonIndex + 1)).trim(),
  };
}

// A dated line sets the day; an undated time earlier than the last one is the next day.
function timedMessages(threadId: string, loggedMessages: LoggedMessage[], requester: string): ThreadMessage[] {
  let dayStartMs = threadDayStart(threadId);
  let previousTimeOfDayMs = -1;
  return loggedMessages.map((loggedMessage, index) => {
    if (loggedMessage.lineDayStartMs !== undefined) {
      dayStartMs = loggedMessage.lineDayStartMs;
      previousTimeOfDayMs = -1;
    }
    const { timeOfDayMs } = loggedMessage;
    if (timeOfDayMs !== undefined && dayStartMs !== undefined && timeOfDayMs < previousTimeOfDayMs) {
      dayStartMs += MS_PER_DAY;
    }
    previousTimeOfDayMs = timeOfDayMs ?? previousTimeOfDayMs;
    const namedSide = loggedMessage.sender === "" ? requester : loggedMessage.sender;
    const [from, to] = loggedMessage.isReply ? [loggedMessage.receiver, namedSide] : [namedSide, loggedMessage.receiver];
    return {
      atLabel: loggedMessage.atLabel,
      atMs: timeOfDayMs === undefined || dayStartMs === undefined ? undefined : dayStartMs + timeOfDayMs,
      n: loggedMessage.n ?? index + 1,
      from,
      to,
      state: loggedMessage.state,
      progress: loggedMessage.progress,
    };
  });
}

function splitLinePrefix(beforeArrow: string) {
  let senderText = beforeArrow.trim();
  const dateMatch = LINE_DATE_PATTERN.exec(senderText);
  senderText = senderText.slice(dateMatch?.[0].length ?? 0);
  const timeMatch = LINE_TIME_PATTERN.exec(senderText);
  senderText = senderText.slice(timeMatch?.[0].length ?? 0);
  const leadingNumberMatch = LEADING_NUMBER_PATTERN.exec(senderText);
  senderText = senderText.slice(leadingNumberMatch?.[0].length ?? 0);
  return { dateMatch, timeMatch, leadingNumberMatch, senderText };
}

// The first arrow line names the requester even when it carries no state, like a brief line.
function firstArrowLineSender(line: string): string | undefined {
  const directionMatch = DIRECTION_PATTERN.exec(line);
  if (directionMatch === null || REPLY_ARROWS.has(directionMatch[0])) {
    return undefined;
  }
  const sender = withoutMessageNumber(splitLinePrefix(line.slice(0, directionMatch.index)).senderText);
  return sender === "" ? undefined : sender;
}

function withoutMessageNumber(text: string): string {
  return text.replace(MESSAGE_NUMBER_PATTERN, " ").trim();
}

export function readInboxThreads(inboxDir: string): InboxThread[] {
  let threadIds: string[];
  try {
    threadIds = fs.readdirSync(inboxDir);
  } catch {
    return [];
  }
  const threads: InboxThread[] = [];
  for (const threadId of threadIds) {
    const thread = readInboxThread(path.join(inboxDir, threadId));
    if (thread !== undefined) {
      threads.push(thread);
    }
  }
  return threads;
}

function readInboxThread(threadDir: string): InboxThread | undefined {
  const threadId = path.basename(threadDir);
  const logFile = path.join(threadDir, LOG_FILE_NAME);
  const stateFile = path.join(threadDir, STATE_FILE_NAME);
  let logText: string;
  let lastActivityMs: number;
  try {
    logText = fs.readFileSync(logFile, "utf8");
    lastActivityMs = fs.statSync(logFile).mtimeMs;
  } catch {
    return undefined;
  }
  let fileState: ThreadState | undefined;
  try {
    fileState = parseThreadState(fs.readFileSync(stateFile, "utf8"));
    lastActivityMs = Math.max(lastActivityMs, fs.statSync(stateFile).mtimeMs);
  } catch {
    fileState = undefined;
  }
  const log = parseThreadLog(threadId, logText);
  const state = fileState ?? log.messages.at(-1)?.state ?? "WORKING";
  return { id: threadId, dir: threadDir, state, ...log, lastActivityMs };
}

function threadDayStart(threadId: string): number | undefined {
  const match = THREAD_DATE_PATTERN.exec(threadId);
  if (match === null) {
    return undefined;
  }
  return localDayStart(match[1], match[2], match[3]);
}

function localDayStart(year: string, month: string, day: string): number | undefined {
  const dayStartMs = new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  return Number.isNaN(dayStartMs) ? undefined : dayStartMs;
}

// Either a "## Summary" section or a "Summary:" line, each running to the next heading.
function summarySection(logText: string): string | undefined {
  const lines = logText.split("\n");
  const startIndex = lines.findIndex((line) => line.trim() === SUMMARY_HEADING || SUMMARY_LINE_PATTERN.test(line.trim()));
  if (startIndex === -1) {
    return undefined;
  }
  const sectionLines = [SUMMARY_LINE_PATTERN.exec(lines[startIndex].trim())?.[1] ?? ""];
  for (const line of lines.slice(startIndex + 1)) {
    if (line.startsWith("## ")) {
      break;
    }
    sectionLines.push(line);
  }
  const summary = sectionLines.join("\n").trim();
  return summary === "" ? undefined : summary;
}
